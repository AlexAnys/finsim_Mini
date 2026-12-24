import { prisma } from "@/lib/db/prisma";
import {
  AI_USE_LABEL,
  FEATURE_CATALOG,
  getCatalogFeature,
  resolveFeatureByPath,
  type FeatureArea,
  type FeatureTier,
} from "@/lib/features/catalog";
import type { AIFeature } from "@/lib/types";
import { averagePercent, isLowPercent, latestGradedPerStudent, scorePercent, type NumericLike } from "@/lib/metrics/scores";
import { currentModelName, defaultTemperatureFor, getProviderForFeature, type EvidenceCounts } from "@/lib/services/ai.service";
import { NOT_USAGE_ACTIONS } from "@/lib/services/server-failure-log";
import { resolveGradingTask } from "@/lib/services/task-version";
import { beijingDate } from "@/lib/utils/beijing-date";
import { answerLabels } from "@/lib/utils/task-quiz-options";

/**
 * 功能使用汇总：给管理员「功能使用」页和两周一次的功能评审用。
 *
 * 只出人数和次数，不出姓名（看具体是谁用的走 summarizeUsage，只有管理员能调）。
 * - 使用人数：这段时间里记过这个功能任何动作的人，按记录当时的角色分。
 * - 打开次数：同一人 30 分钟内重复打开只算一次（见 usage-tracking.service）。
 * - AI 调用：按 AI 用途（AiRun.feature）汇总，一个用途可能被几个功能共用，所以单列一张表。
 * - 反馈：按反馈提交时所在页面认出功能，页面里的标签和弹窗归到所在页面的功能。
 * - 回头用：在两个不同日子（北京时间）都用过这个功能的人数。
 * - 任务结果：这段时间交的作业按类型汇总，成绩口径全部来自 lib/metrics/scores.ts。
 * - 批改失败：按审计日志里的 ai_grading.failed 归类原因、按北京日期数次数；报错原文只在服务器上归类，不出现在汇总里。
 * - AI 批改调用：次数、失败、第一遍引用对不上而重批的次数、耗时；公布方式：这段时间有人交的任务各用哪种。
 * - 判断题旧错：#118 以前选对却记 0 分的有多少，不限这段时间；只数，不改分。
 */

export interface FeatureUsageRow {
  key: string;
  name: string;
  area: FeatureArea;
  tier: FeatureTier;
  usedWhen: string;
  flag: string | null;
  people: { student: number; teacher: number; admin: number; total: number };
  /** 在两个不同日子都用过的人数 */
  returning: number;
  opens: number;
  actions: Record<string, number>;
  actionLabels: Record<string, string>;
  lastAt: string | null;
  feedback: number;
}

export interface AiUsageRow {
  feature: string;
  label: string;
  usedBy: string[];
  calls: number;
  failed: number;
  people: number;
  costUSD: number;
  tokens: number;
  /** 记下了费用的调用次数；为 0 时 costUSD 的 0 表示「没记」而不是「没花」 */
  costKnownCalls: number;
}

export interface TaskOutcomeRow {
  taskType: string;
  /** 这段时间有人交的任务数 */
  tasks: number;
  students: number;
  submissions: number;
  graded: number;
  released: number;
  needsReview: number;
  failed: number;
  /** 有有效成绩的人次：每个任务每人只算最近一次 */
  gradedStudents: number;
  avgPercent: number | null;
  lowScoreStudents: number;
  /** 交过、批改失败、到现在这个任务还没有有效成绩的人次（每个任务每人算一次） */
  failedWithoutScore: number;
}

export type GradingFailureReason = "evidence" | "format" | "timeout" | "provider" | "missing_data" | "other";

export interface GradingFailureSummary {
  /** 这段时间批改失败、交给老师的次数（自动重批都没成功的；含后来老师重新批改成功的） */
  events: number;
  /** 失败后还会自动重批的那几次（负责人 2026-12-18 起：最多批 3 次），不算进 events */
  retried: number;
  byReason: Array<{ taskType: string; reason: GradingFailureReason; events: number; retried: number }>;
  /** 交给老师的失败按北京日期，看是不是还在发生 */
  byDay: Array<{ day: string; events: number }>;
}

/** 批改失败原因归类：只出类别，报错原文不离开服务器 */
export function classifyGradingFailure(error: unknown): GradingFailureReason {
  const msg = typeof error === "string" ? error : "";
  if (msg.includes("AI_EVIDENCE_INVALID")) return "evidence";
  if (/^(MISSING_|SUBMISSION_NOT_FOUND)/.test(msg)) return "missing_data";
  // zod 4 的校验错误消息是序列化的问题数组（含 custom、too_big、too_small 等），都是 AI 输出不合格
  if (/^\s*\[\s*\{[\s\S]*"code"\s*:/.test(msg)) return "format";
  if (/AI_TIMEOUT|timeout|timed out|abort|deadline/i.test(msg)) return "timeout";
  if (/json|unexpected (end|token)|zod|invalid_type/i.test(msg)) return "format";
  if (/AI_PROVIDER|RATE_LIMIT|AI_EMPTY_RESPONSE|AI_INCOMPLETE_RESPONSE|AI_GENERATE_FAILED|fetch failed|ECONN|socket|network|quota|\b[45]\d\d\b/i.test(msg)) return "provider";
  return "other";
}

export function summarizeGradingFailures(
  rows: ReadonlyArray<{ createdAt: Date; metadata: unknown }>,
): GradingFailureSummary {
  const byReason = new Map<string, { taskType: string; reason: GradingFailureReason; events: number; retried: number }>();
  const byDay = new Map<string, number>();
  let events = 0;
  let retried = 0;
  for (const row of rows) {
    const meta = (row.metadata && typeof row.metadata === "object" ? row.metadata : {}) as Record<string, unknown>;
    const taskType = typeof meta.taskType === "string" ? meta.taskType : "unknown";
    const reason = classifyGradingFailure(meta.error);
    const key = `${taskType}:${reason}`;
    const entry = byReason.get(key) ?? { taskType, reason, events: 0, retried: 0 };
    byReason.set(key, entry);
    if (meta.willRetry === true) {
      entry.retried++;
      retried++;
      continue;
    }
    entry.events++;
    events++;
    const day = beijingDate(row.createdAt);
    byDay.set(day, (byDay.get(day) ?? 0) + 1);
  }
  return {
    events,
    retried,
    byReason: [...byReason.values()].sort(
      (a, b) => a.taskType.localeCompare(b.taskType) || b.events - a.events || a.reason.localeCompare(b.reason),
    ),
    byDay: [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, events]) => ({ day, events })),
  };
}

export interface GradingRunSummary {
  /** 这段时间交上来的模拟对话作业的 AI 批改调用次数（含第一遍引用对不上后的重批；老师试批不算） */
  runs: number;
  failed: number;
  /** 第一遍引用的学生原话对不上、带着提示重批的次数 */
  evidenceRetries: number;
  /** 新教学模式的批改调用（另一套评分，不做逐字引用核对） */
  teachingReviews: number;
  /** 单次调用耗时（秒，按排名取中位、九成、最长）；没有记录时为 null */
  seconds: { median: number; p90: number; max: number } | null;
  /** 实际调用的模型 */
  byModel: Array<{ model: string; runs: number }>;
}

export function summarizeGradingRuns(
  rows: ReadonlyArray<{ status: string; latencyMs: number | null; metadata: unknown; model?: string | null }>,
): GradingRunSummary {
  const flag = (meta: unknown, key: string) =>
    !!meta && typeof meta === "object" && (meta as Record<string, unknown>)[key] === true;
  // 只算交上来的作业的批改（带 submissionId）；老师试批之类的调用不算
  const graded = rows.filter((r) => {
    const meta = r.metadata && typeof r.metadata === "object" ? (r.metadata as Record<string, unknown>) : {};
    return typeof meta.submissionId === "string";
  });
  const latencies = graded
    .map((r) => r.latencyMs)
    .filter((ms): ms is number => typeof ms === "number" && Number.isFinite(ms))
    .sort((a, b) => a - b);
  const rank = (p: number) => Math.round(latencies[Math.max(0, Math.ceil(p * latencies.length) - 1)] / 1000);
  return {
    runs: graded.length,
    failed: graded.filter((r) => r.status === "failed").length,
    evidenceRetries: graded.filter((r) => flag(r.metadata, "evidenceRetry")).length,
    teachingReviews: graded.filter((r) => flag(r.metadata, "teachingReview")).length,
    seconds: latencies.length ? { median: rank(0.5), p90: rank(0.9), max: rank(1) } : null,
    byModel: countBy(graded.map((r) => currentModelName(r.model || "unknown")))
      .map(([model, runs]) => ({ model, runs })),
  };
}

/** 按次数从多到少、同数按名字排 */
function countBy(keys: string[]): Array<[string, number]> {
  const map = new Map<string, number>();
  for (const key of keys) map.set(key, (map.get(key) ?? 0) + 1);
  return [...map.entries()].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
}

export interface GradingCheckSummary {
  /** 这段时间批完的模拟对话作业（每批完一次算一次） */
  graded: number;
  /** 其中记下了引用原话核对的（2026-12-18 修复上线后的批改才有） */
  checked: number;
  /** 批完但交老师复核、先不出分的（引用对不上，或对话记录对不上） */
  heldForReview: number;
  /** 第一遍有引用对不上、带提示重问过的 */
  retried: number;
  /** 重问本身出错或超时、改用第一遍评分的 */
  retryFailed: number;
  /** 引用原话按类别的条数：exact 原样找到、loose 只差标点空格、client 其实是客户的话、joined 把几句拼成一句、missing 都找不到 */
  firstPass: EvidenceCounts;
  final: EvidenceCounts;
}

const emptyCounts = (): EvidenceCounts => ({ checked: 0, exact: 0, loose: 0, client: 0, joined: 0, missing: 0 });

export function summarizeGradingChecks(rows: ReadonlyArray<{ metadata: unknown }>): GradingCheckSummary {
  const out: GradingCheckSummary = { graded: 0, checked: 0, heldForReview: 0, retried: 0, retryFailed: 0, firstPass: emptyCounts(), final: emptyCounts() };
  const add = (into: EvidenceCounts, from: unknown) => {
    if (!from || typeof from !== "object") return;
    for (const key of Object.keys(into) as Array<keyof EvidenceCounts>) {
      const n = (from as Record<string, unknown>)[key];
      if (typeof n === "number" && Number.isFinite(n)) into[key] += n;
    }
  };
  for (const row of rows) {
    const meta = (row.metadata && typeof row.metadata === "object" ? row.metadata : {}) as Record<string, unknown>;
    if (meta.taskType !== "simulation") continue;
    out.graded++;
    if (meta.heldForReview === true) out.heldForReview++;
    const check = meta.evidenceCheck as Record<string, unknown> | undefined;
    if (!check || typeof check !== "object") continue;
    out.checked++;
    if (check.retried === true) out.retried++;
    if (check.retryFailed === true) out.retryFailed++;
    add(out.firstPass, check.firstPass);
    add(out.final, check.final);
  }
  return out;
}

export interface GradingSettingsSummary {
  /** 正式站没被老师改过时，模拟对话批改用的设置（按服务器上的配置现算）；服务没配置时为 null */
  defaults: { provider: string; model: string; temperature: number; thinking: "disabled"; timeoutSeconds: number } | null;
  /** 老师在「AI 工具设置」里改过模拟对话批改的：按设置组合数人数，不带老师是谁、不带补充要求原文 */
  teacherOverrides: Array<{ provider: string | null; model: string | null; thinking: string; temperature: number | null; extraPrompt: boolean; teachers: number }>;
}

export function summarizeGradingSettings(
  rows: ReadonlyArray<{ provider: string | null; model: string | null; thinking: string; temperature: number | null; systemPromptSuffix: string | null }>,
): GradingSettingsSummary {
  let defaults: GradingSettingsSummary["defaults"] = null;
  try {
    const { provider, model } = getProviderForFeature("evaluation", null);
    // 批改默认不开深度思考（getProviderOptions：没有老师设置时为 disabled），一份批改最多 90 秒（grading.service）
    defaults = { provider: provider.name, model, temperature: defaultTemperatureFor("evaluation"), thinking: "disabled", timeoutSeconds: 90 };
  } catch {
    defaults = null;
  }
  const groups = new Map<string, GradingSettingsSummary["teacherOverrides"][number]>();
  for (const row of rows) {
    const entry = { provider: row.provider, model: row.model && currentModelName(row.model), thinking: row.thinking, temperature: row.temperature, extraPrompt: !!row.systemPromptSuffix?.trim() };
    const key = JSON.stringify(entry);
    const group = groups.get(key) ?? { ...entry, teachers: 0 };
    group.teachers++;
    groups.set(key, group);
  }
  return { defaults, teacherOverrides: [...groups.values()].sort((a, b) => b.teachers - a.teachers) };
}

export interface ReleaseModeRow {
  taskType: string;
  /** 老师统一公布 */
  manual: number;
  /** 批完就自动公布 */
  autoImmediate: number;
  /** 到设定时间自动公布 */
  autoScheduled: number;
}

export function summarizeReleaseModes(
  rows: ReadonlyArray<{ taskType: string; releaseMode: string; autoReleaseAt: Date | null }>,
): ReleaseModeRow[] {
  const byType = new Map<string, ReleaseModeRow>();
  for (const row of rows) {
    const entry = byType.get(row.taskType) ?? { taskType: row.taskType, manual: 0, autoImmediate: 0, autoScheduled: 0 };
    if (row.releaseMode !== "auto") entry.manual++;
    else if (row.autoReleaseAt) entry.autoScheduled++;
    else entry.autoImmediate++;
    byType.set(row.taskType, entry);
  }
  return [...byType.values()].sort((a, b) => a.taskType.localeCompare(b.taskType));
}

export interface OutcomeSubmission {
  taskType: string;
  taskId: string;
  taskInstanceId: string | null;
  studentId: string;
  status: string;
  score: NumericLike;
  maxScore: NumericLike;
  submittedAt: Date | null;
  releasedAt: Date | null;
  reviewReason: string | null;
}

// 没有发布实例的单独提交按任务本身分组，不同任务不能混成一个
const taskKey = (row: Pick<OutcomeSubmission, "taskId" | "taskInstanceId">) =>
  row.taskInstanceId ? `instance:${row.taskInstanceId}` : `task:${row.taskId}`;

/**
 * 按任务类型汇总提交和成绩（不含任何人名或 id）。
 * earlierGraded：这段时间以前已批改的提交，只用来判断「失败后还没成绩」，不计入这段时间的成绩。
 */
export function summarizeTaskOutcomes(
  rows: ReadonlyArray<OutcomeSubmission>,
  earlierGraded: ReadonlyArray<OutcomeSubmission> = [],
): TaskOutcomeRow[] {
  const earlierByTask = new Map<string, OutcomeSubmission[]>();
  for (const row of earlierGraded) earlierByTask.set(taskKey(row), [...(earlierByTask.get(taskKey(row)) ?? []), row]);
  const byType = new Map<string, OutcomeSubmission[]>();
  for (const row of rows) byType.set(row.taskType, [...(byType.get(row.taskType) ?? []), row]);
  return [...byType.entries()].map(([taskType, list]) => {
    const byTask = new Map<string, OutcomeSubmission[]>();
    for (const row of list) byTask.set(taskKey(row), [...(byTask.get(taskKey(row)) ?? []), row]);
    const latestByTask = [...byTask.entries()].map(([key, subs]) => ({ key, subs, latest: latestGradedPerStudent(subs) }));
    const latest = latestByTask.flatMap((t) => t.latest);
    const failedWithoutScore = latestByTask.reduce((n, { key, subs, latest: scored }) => {
      const withScore = new Set(
        [...scored, ...latestGradedPerStudent(earlierByTask.get(key) ?? [])].map((r) => r.studentId),
      );
      const failedStudents = new Set(subs.filter((r) => r.status === "failed").map((r) => r.studentId));
      return n + [...failedStudents].filter((id) => !withScore.has(id)).length;
    }, 0);
    return {
      taskType,
      tasks: byTask.size,
      students: new Set(list.map((r) => r.studentId)).size,
      submissions: list.length,
      graded: list.filter((r) => r.status === "graded").length,
      released: list.filter((r) => r.releasedAt).length,
      needsReview: list.filter((r) => r.reviewReason).length,
      failed: list.filter((r) => r.status === "failed").length,
      gradedStudents: latest.length,
      avgPercent: averagePercent(latest),
      lowScoreStudents: latest.filter((r) => isLowPercent(scorePercent(r.score, r.maxScore) as number)).length,
      failedWithoutScore,
    };
  });
}

/**
 * 判断题选对却记了 0 分的：#118 以前普通测验的作答页把答案写死成 true / false，和选项名 A / B 比不上。
 * 不含：自适应测验里标准答案写成 true、选项却是 A/B 的（现在的出题和导入都直接写 A/B，应该很少）。
 */
export interface MisjudgedTrueFalseSummary {
  /** 查过的份数：已批改、答案里有 true / false 的 */
  checked: number;
  /** 其中题目对不上的份数（老师后来重建过题目），看不出判没判错 */
  unmatched: number;
  submissions: number;
  questions: number;
  students: number;
  tasks: number;
  released: number;
  /** 总分和批改明细对不上，或标着老师评过：老师可能已经补过分，不能直接再加 */
  changedByTeacher: number;
  /** 少给的题目分值。没算迟交扣分；同一人交过几次的，每份都算 */
  missingPoints: number;
}

type GradedTask = {
  taskName: string;
  taskType: string;
  quizQuestions: Array<{ id: string; type: string; options: unknown; correctOptionIds: string[]; points: number }>;
};

interface OldTrueFalseRow {
  answers: unknown;
  evaluation: unknown;
  submission: {
    taskId: string;
    studentId: string;
    score: NumericLike;
    maxScore: NumericLike;
    releasedAt: Date | null;
    taskSnapshot: unknown;
    taskInstance: { taskSnapshot: unknown } | null;
    task: GradedTask;
  };
}

interface QuizEvaluation {
  quizBreakdown?: Array<{ questionId?: string; score?: number; maxScore?: number; correct?: boolean }>;
  latePenalty?: { adjustedScore?: number };
  gradedByTeacher?: boolean;
}

/** 12-23 以前老师手动改分不留标记，只能看总分和批改明细加起来还对不对得上（有迟交扣分的比扣完的分） */
function changedByTeacher(evaluation: QuizEvaluation, score: NumericLike, maxScore: NumericLike): boolean {
  if (evaluation.gradedByTeacher) return true;
  const total = (key: "score" | "maxScore") => (evaluation.quizBreakdown ?? []).reduce((sum, b) => sum + (b[key] ?? 0), 0);
  const differs = (stored: NumericLike, computed: number) => Math.abs(Number(stored ?? 0) - computed) > 0.01;
  return differs(score, evaluation.latePenalty?.adjustedScore ?? total("score")) || differs(maxScore, total("maxScore"));
}

/**
 * 对错用现在批改的同一套读法重新比；原来就选错的、批改当时判对的都不算。
 * 题目和批改时一样取：先这份提交自己的那一版，没有就用发布时的；9-09 以前按现行题目作答，题号对不上时改看现行的。
 */
async function summarizeMisjudgedTrueFalse(rows: AsyncIterable<OldTrueFalseRow>): Promise<MisjudgedTrueFalseSummary> {
  const students = new Set<string>();
  const tasks = new Set<string>();
  const summary = { checked: 0, unmatched: 0, submissions: 0, questions: 0, released: 0, changedByTeacher: 0, missingPoints: 0 };
  for await (const { answers, evaluation, submission } of rows) {
    summary.checked += 1;
    const graded = (evaluation ?? {}) as QuizEvaluation;
    const picks = new Map(
      (Array.isArray(answers) ? (answers as Array<{ questionId: string; selectedOptionIds?: string[] }>) : []).map((a) => [a.questionId, a.selectedOptionIds]),
    );
    const questions = [submission.taskSnapshot ?? submission.taskInstance?.taskSnapshot, null]
      .map((snapshot) => resolveGradingTask(snapshot, submission.task).quizQuestions ?? [])
      .find((version) => [...picks.keys()].every((id) => version.some((q) => q.id === id)));
    if (!questions) {
      summary.unmatched += 1;
      continue;
    }
    const wronged = questions.filter((q) => {
      if (q.type !== "true_false") return false;
      const [picked] = answerLabels(q.type, picks.get(q.id), q.options);
      const [key] = answerLabels(q.type, q.correctOptionIds, q.options);
      return !!picked && picked === key && graded.quizBreakdown?.find((b) => b.questionId === q.id)?.correct === false;
    });
    if (wronged.length === 0) continue;
    summary.submissions += 1;
    summary.questions += wronged.length;
    summary.missingPoints += wronged.reduce((sum, q) => sum + q.points, 0);
    if (submission.releasedAt) summary.released += 1;
    if (changedByTeacher(graded, submission.score, submission.maxScore)) summary.changedByTeacher += 1;
    students.add(submission.studentId);
    tasks.add(submission.taskId);
  }
  return { ...summary, students: students.size, tasks: tasks.size };
}

export interface UsageReport {
  since: string;
  until: string;
  days: number;
  totals: { people: { student: number; teacher: number; admin: number }; events: number; aiCalls: number; aiCostUSD: number; aiCostKnownCalls: number; feedback: number };
  /** 注册账号数（全部，不限这段时间） */
  accounts: { student: number; teacher: number; admin: number };
  features: FeatureUsageRow[];
  ai: AiUsageRow[];
  tasks: TaskOutcomeRow[];
  gradingFailures: GradingFailureSummary;
  gradingRuns: GradingRunSummary;
  gradingChecks: GradingCheckSummary;
  gradingSettings: GradingSettingsSummary;
  /** 这段时间有人交的任务（发布实例）按公布方式 */
  releaseModes: ReleaseModeRow[];
  /** 全部时间，不限这段时间。以前判错的分补不补定下来以后，这一项就可以删 */
  misjudgedTrueFalse: MisjudgedTrueFalseSummary;
  /** 记录里有、目录里已经没有的功能（改名或删掉后的旧记录） */
  unknownFeatures: Array<{ feature: string; events: number }>;
}


const DAY_MS = 24 * 60 * 60 * 1000;

const OUTCOME_SELECT = {
  taskType: true, taskId: true, taskInstanceId: true, studentId: true, status: true, score: true, maxScore: true,
  submittedAt: true, releasedAt: true, reviewReason: true,
} as const;

const OLD_TRUE_FALSE_SELECT = {
  id: true,
  answers: true,
  evaluation: true,
  submission: {
    select: {
      taskId: true,
      studentId: true,
      score: true,
      maxScore: true,
      releasedAt: true,
      taskSnapshot: true,
      taskInstance: { select: { taskSnapshot: true } },
      task: {
        select: {
          taskName: true,
          taskType: true,
          quizQuestions: { select: { id: true, type: true, options: true, correctOptionIds: true, points: true } },
        },
      },
    },
  },
} as const;

const OLD_TRUE_FALSE_BATCH = 100;

/** 每份都带着题目，一次全读会占很多内存：先在库里挑出答案是 true / false 的，再一批一批读 */
async function* oldTrueFalseRows() {
  for (let after = ""; ; ) {
    const rows = await prisma.quizSubmission.findMany({
      where: {
        OR: ["true", "false"].map((id) => ({ answers: { array_contains: [{ selectedOptionIds: [id] }] } })),
        submission: { status: "graded", deletedAt: null },
        ...(after && { id: { gt: after } }),
      },
      select: OLD_TRUE_FALSE_SELECT,
      orderBy: { id: "asc" },
      take: OLD_TRUE_FALSE_BATCH,
    });
    yield* rows;
    if (rows.length < OLD_TRUE_FALSE_BATCH) return;
    after = rows[rows.length - 1].id;
  }
}

function pathOf(pageUrl: string): string | null {
  try {
    return new URL(pageUrl, "http://local").pathname;
  } catch {
    return null;
  }
}

export async function getUsageReport(options: { days?: number; now?: Date } = {}): Promise<UsageReport> {
  const days = options.days ?? 14;
  const until = options.now ?? new Date();
  const since = new Date(until.getTime() - days * DAY_MS);
  const range = { gte: since, lte: until };

  const [events, aiByStatus, aiByUser, feedbacks, accountRows, submissions, gradingAuditRows, gradingRunRows, instanceRows, gradingSettingRows] = await Promise.all([
    prisma.usageEvent.groupBy({
      by: ["feature", "action", "role", "userId"],
      where: { action: { notIn: [...NOT_USAGE_ACTIONS] }, createdAt: range },
      _count: { _all: true },
      _min: { createdAt: true },
      _max: { createdAt: true },
    }),
    prisma.aiRun.groupBy({
      by: ["feature", "status"],
      where: { createdAt: range },
      _count: { _all: true, costEstUSD: true },
      _sum: { costEstUSD: true, inputTokens: true, outputTokens: true },
    }),
    prisma.aiRun.groupBy({ by: ["feature", "userId"], where: { createdAt: range } }),
    prisma.feedback.findMany({ where: { createdAt: range }, select: { pageUrl: true, userRole: true } }),
    prisma.user.groupBy({ by: ["role"], _count: { _all: true } }),
    prisma.submission.findMany({ where: { submittedAt: range, deletedAt: null }, select: OUTCOME_SELECT }),
    prisma.auditLog.findMany({
      where: { action: { in: ["ai_grading.failed", "ai_grading.complete"] }, createdAt: range },
      select: { action: true, createdAt: true, metadata: true },
    }),
    prisma.aiRun.findMany({
      where: { feature: "evaluation", createdAt: range },
      select: { status: true, latencyMs: true, metadata: true, model: true },
    }),
    prisma.taskInstance.findMany({
      where: { submissions: { some: { submittedAt: range, deletedAt: null } } },
      select: { taskType: true, releaseMode: true, autoReleaseAt: true },
    }),
    prisma.aiToolSetting.findMany({
      where: { toolKey: "simulationGrading" },
      select: { provider: true, model: true, thinking: true, temperature: true, systemPromptSuffix: true },
    }),
  ]);

  // 批改失败的人在这段时间以前可能已经有过有效成绩（例如重交后失败）：只查这些人的旧成绩
  const failedStudentIds = [...new Set(submissions.filter((r) => r.status === "failed").map((r) => r.studentId))];
  const earlierGraded = failedStudentIds.length
    ? await prisma.submission.findMany({
        where: { studentId: { in: failedStudentIds }, status: "graded", deletedAt: null, submittedAt: { lt: since } },
        select: OUTCOME_SELECT,
      })
    : [];

  type Acc = {
    people: Record<string, Set<string>>;
    span: Map<string, { first: Date; last: Date }>;
    opens: number;
    actions: Record<string, number>;
    lastAt: Date | null;
  };
  const acc = new Map<string, Acc>();
  const activePeople: Record<string, Set<string>> = { student: new Set(), teacher: new Set(), admin: new Set() };
  const unknown = new Map<string, number>();
  let totalEvents = 0;
  for (const row of events) {
    const count = row._count._all;
    totalEvents += count;
    if (!getCatalogFeature(row.feature)) {
      unknown.set(row.feature, (unknown.get(row.feature) ?? 0) + count);
      continue;
    }
    const entry: Acc = acc.get(row.feature) ?? { people: {}, span: new Map(), opens: 0, actions: {}, lastAt: null };
    const role = row.role ?? "unknown";
    if (row.userId) {
      (entry.people[role] ??= new Set()).add(row.userId);
      activePeople[role]?.add(row.userId);
      const first = row._min?.createdAt;
      const lastSeen = row._max.createdAt;
      if (first && lastSeen) {
        const prev = entry.span.get(row.userId);
        entry.span.set(row.userId, {
          first: prev && prev.first < first ? prev.first : first,
          last: prev && prev.last > lastSeen ? prev.last : lastSeen,
        });
      }
    }
    if (row.action === "open") entry.opens += count;
    else entry.actions[row.action] = (entry.actions[row.action] ?? 0) + count;
    const last = row._max.createdAt;
    if (last && (!entry.lastAt || last > entry.lastAt)) entry.lastAt = last;
    acc.set(row.feature, entry);
  }

  const feedbackByFeature = new Map<string, number>();
  for (const fb of feedbacks) {
    const path = pathOf(fb.pageUrl);
    const def = path ? resolveFeatureByPath(path, fb.userRole) : undefined;
    if (def) feedbackByFeature.set(def.key, (feedbackByFeature.get(def.key) ?? 0) + 1);
  }

  const features: FeatureUsageRow[] = FEATURE_CATALOG.map((def) => {
    const entry = acc.get(def.key);
    const count = (role: string) => entry?.people[role]?.size ?? 0;
    const people = { student: count("student"), teacher: count("teacher"), admin: count("admin"), total: 0 };
    people.total = new Set(Object.values(entry?.people ?? {}).flatMap((s) => [...s])).size;
    return {
      key: def.key,
      name: def.name,
      area: def.area,
      tier: def.tier,
      usedWhen: def.usedWhen,
      flag: def.flag ?? null,
      people,
      returning: [...(entry?.span.values() ?? [])].filter((s) => beijingDate(s.first) !== beijingDate(s.last)).length,
      opens: entry?.opens ?? 0,
      actions: entry?.actions ?? {},
      actionLabels: { ...(def.actions ?? {}) },
      lastAt: entry?.lastAt ? entry.lastAt.toISOString() : null,
      feedback: feedbackByFeature.get(def.key) ?? 0,
    };
  });

  const aiAcc = new Map<string, { calls: number; failed: number; cost: number; people: number; tokens: number; costKnown: number }>();
  for (const row of aiByStatus) {
    const entry = aiAcc.get(row.feature) ?? { calls: 0, failed: 0, cost: 0, people: 0, tokens: 0, costKnown: 0 };
    entry.calls += row._count._all;
    if (row.status === "failed") entry.failed += row._count._all;
    entry.cost += Number(row._sum.costEstUSD ?? 0);
    entry.tokens += (row._sum.inputTokens ?? 0) + (row._sum.outputTokens ?? 0);
    entry.costKnown += row._count.costEstUSD ?? 0;
    aiAcc.set(row.feature, entry);
  }
  for (const row of aiByUser) {
    const entry = aiAcc.get(row.feature);
    if (entry) entry.people += 1;
  }
  const ai: AiUsageRow[] = [...aiAcc.entries()]
    .map(([feature, v]) => ({
      feature,
      label: AI_USE_LABEL[feature as AIFeature] ?? feature,
      usedBy: FEATURE_CATALOG.filter((f) => (f.ai as readonly string[] | undefined)?.includes(feature)).map((f) => f.name),
      calls: v.calls,
      failed: v.failed,
      people: v.people,
      costUSD: Math.round(v.cost * 10_000) / 10_000,
      tokens: v.tokens,
      costKnownCalls: v.costKnown,
    }))
    .sort((a, b) => b.calls - a.calls);

  return {
    since: since.toISOString(),
    until: until.toISOString(),
    days,
    totals: {
      people: {
        student: activePeople.student.size,
        teacher: activePeople.teacher.size,
        admin: activePeople.admin.size,
      },
      events: totalEvents,
      aiCalls: ai.reduce((n, r) => n + r.calls, 0),
      aiCostUSD: Math.round(ai.reduce((n, r) => n + r.costUSD, 0) * 10_000) / 10_000,
      aiCostKnownCalls: ai.reduce((n, r) => n + r.costKnownCalls, 0),
      feedback: feedbacks.length,
    },
    accounts: {
      student: accountRows.find((r) => r.role === "student")?._count._all ?? 0,
      teacher: accountRows.find((r) => r.role === "teacher")?._count._all ?? 0,
      admin: accountRows.find((r) => r.role === "admin")?._count._all ?? 0,
    },
    features,
    ai,
    tasks: summarizeTaskOutcomes(submissions, earlierGraded),
    gradingFailures: summarizeGradingFailures(gradingAuditRows.filter((r) => r.action === "ai_grading.failed")),
    gradingRuns: summarizeGradingRuns(gradingRunRows),
    gradingChecks: summarizeGradingChecks(gradingAuditRows.filter((r) => r.action === "ai_grading.complete")),
    gradingSettings: summarizeGradingSettings(gradingSettingRows),
    releaseModes: summarizeReleaseModes(instanceRows),
    misjudgedTrueFalse: await summarizeMisjudgedTrueFalse(oldTrueFalseRows()),
    unknownFeatures: [...unknown.entries()].map(([feature, n]) => ({ feature, events: n })),
  };
}

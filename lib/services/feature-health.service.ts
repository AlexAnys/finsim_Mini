import type { AsyncJobType } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import type { AIFeature } from "@/lib/types";
import { deploymentIdentity } from "@/lib/services/health.service";
import { listServerFailures } from "@/lib/services/server-failure-log";
import { classifyGradingFailure, type GradingFailureReason } from "@/lib/services/usage-report.service";

/**
 * 核心功能是不是在连续失败（负责人 2026-12-22 同意先做的最小一版：连续失败就自动开问题单并附原因）。
 *
 * 数据来自已有的记录：AI 调用（AiRun）、后台任务（AsyncJob）、接口意外报错（server-failure-log）。
 * 结果会写进公开仓库的问题单，所以只出功能名、次数、时间、原因类别和错误代码；
 * 报错原文可能夹着学生作答，姓名、邮箱、id 和原文一律不出这个文件。
 * 开单、补充、恢复后关单由 .github/scripts/feature_watch_notify.py 做，规则见 agent_docs/feature-watch.md。
 */
export type FailureReason =
  | GradingFailureReason
  | "quota"
  | "auth"
  | "not_configured"
  | "rate_limit"
  | "content_blocked"
  | "stuck"
  | "attachment"
  | "database"
  | "code";

interface WatchedFunction {
  key: string;
  name: string;
  /** 连续失败几次算出事，默认 3 */
  openAfter?: number;
  unit: "人" | "份作业" | "次操作";
}

/** 盯哪些功能：老师建任务 → 学生作答 → AI 批改 → 结果回到老师这条主线。一次失败只算在一个功能上。 */
export const WATCHED_FUNCTIONS: readonly WatchedFunction[] = [
  { key: "chat", name: "学生模拟对话", unit: "人" },
  // 批改任务标为失败时，已经自动重批满 3 次（async-job.service），一份就算连续失败
  { key: "grading", name: "作业批改", openAfter: 1, unit: "份作业" },
  { key: "buddy", name: "学习伙伴", unit: "人" },
  { key: "task_draft", name: "老师用 AI 出题", unit: "人" },
  { key: "import", name: "导入题目和素材", unit: "次操作" },
  { key: "prep_tools", name: "AI 备课工具", unit: "人" },
  { key: "insights", name: "数据洞察", unit: "人" },
];

const AI_FEATURES: AIFeature[] = [
  "simulation", "studyBuddyReply", "taskDraft", "quizDraft", "subjectiveDraft", "importParse",
  "lessonPolish", "ideologyMining", "questionAnalysis", "examCheck", "insights", "weeklyInsight",
];
const GRADING_FEATURES: AIFeature[] = ["evaluation", "quizGrade", "subjectiveGrade"];

/**
 * 这次 AI 调用算在哪个功能上。同一个 AI 用途会被几个功能共用，只看用途会记错账：
 * 模拟对话的苏格拉底提示也记成 studyBuddyReply，读课程素材也记成 taskDraft。返回 null 表示不看。
 */
export function functionOfRun(run: { feature: string; metadata: unknown }): string | null {
  const meta = metaOf(run.metadata);
  if (meta.probe) return null; // 老师在设置里点「测试连接」，填错了失败很正常
  switch (run.feature) {
    case "simulation":
      return "chat";
    case "studyBuddyReply":
      return meta.studyBuddyPostId ? "buddy" : null; // 其余是对话里的提示，失败时学生只是看不到提示
    case "taskDraft":
    case "quizDraft":
    case "subjectiveDraft":
      return meta.sourceId ? "import" : "task_draft";
    case "importParse":
      return "import";
    case "lessonPolish":
    case "ideologyMining":
    case "questionAnalysis":
    case "examCheck":
      if (meta.tool === "questionBank") return "import";
      return meta.tool === "workAssistant" ? "prep_tools" : null; // 其余是后台给题目打标签
    case "insights":
    case "weeklyInsight":
      return "insights";
    default:
      return null;
  }
}

/**
 * 这两类后台任务里的 AI 失败会被接住、任务照样标成功，所以好坏看 AI 调用；
 * 任务本身只看程序出错和卡住（文件读不出来这类提示是给老师的，不算功能坏了）。
 */
const JOB_FUNCTION: Partial<Record<AsyncJobType, string>> = {
  submission_grade: "grading",
  task_import_parse: "import",
  knowledge_source_ingest: "import",
  ai_work_assistant: "prep_tools",
};
const JOB_DEFECTS: FailureReason[] = ["stuck", "code", "database"];

/** 接口的中文名；没列出的用路径 */
const ROUTE_NAMES: Record<string, string> = {
  unknown: "没认出来的接口",
  "/api/submissions": "学生交卷",
  "/api/ai/chat": "学生模拟对话的接口",
  "/api/lms/tasks/[id]/adaptive-quiz/next": "自适应测验取下一题",
};

const MINUTE = 60_000;
const WINDOW_HOURS = 24;
/** 没批成的作业不会因为过了一天就不算：两周内的都等到有成绩为止，单子才关 */
const UNGRADED_DAYS = 14;
const OPEN_AFTER = 3;
/** 时好时坏：最近 10 次里失败 5 次也算出事 */
const RECENT = 10;
const RECENT_FAILED = 5;
/** 恢复：连着成功 8 次，或者有成功而且 2 小时没再失败 */
const RECOVER_SUCCESSES = 8;
const RECOVER_QUIET_MS = 120 * MINUTE;
/** 接口报错没有对应的成功记录，只数 1 小时内的 */
const API_WITHIN_MS = 60 * MINUTE;
/** 主模型失败后换备用模型，是同一次操作 */
const FALLBACK_PAIR_MS = 3 * MINUTE;
/** 读一份素材会连着调几次 AI（摘要、目录、精简重试），也是同一次操作，以最后一次为准 */
const SOURCE_PAIR_MS = 10 * MINUTE;

/** AI 输出里允许原样写出来的字段名；其余（例如 AI 自己起的键名）写成 * */
const SAFE_FIELDS = new Set([
  "reply", "mood_score", "mood_label", "student_perf", "deviated_dimensions", "card_verdict",
  "totalScore", "feedback", "rubricBreakdown", "criterionId", "score", "maxScore", "comment", "evidence", "studentText", "conceptTags",
  "title", "description", "questions", "prompt", "options", "correctAnswer", "explanation", "points", "type",
  "summary", "chapters", "sections", "commonIssues", "highlights",
]);

/** 报错原文归类。先认夹着用户内容的格式错误，免得作答里的「余额」「429」被当成 AI 服务的报错。 */
export function classifyFailure(error: string): FailureReason {
  if (error.startsWith("AI_PROVIDER_NOT_CONFIGURED")) return "not_configured";
  if (error.startsWith("STUCK_TIMEOUT")) return "stuck";
  if (error.startsWith("ATTACHMENT_")) return "attachment";
  if (isFormatError(error)) return "format";
  // 后台任务只存了 Prisma 的报错原文：开头是换行，写的是代码里的叫法（prisma、tx…）
  if (/^P\d{4}$|^\s*Invalid `[^`\n]+` invocation|^\s*Transaction API error|^PrismaClient/.test(error)) return "database";
  if (/^(TypeError|ReferenceError|RangeError|SyntaxError)$|^Cannot (read|destructure|access)|is not (a function|defined|iterable)/.test(error)) return "code";
  if (/insufficient.{0,20}balance|quota|\b402\b/i.test(error)) return "quota";
  if (/api.?key|authenticat|unauthorized|\b40[13]\b/i.test(error)) return "auth";
  if (/rate.?limit|too many requests|\b429\b/i.test(error)) return "rate_limit";
  if (/content exists risk|content.?(filter|policy|moderation)/i.test(error)) return "content_blocked";
  return classifyGradingFailure(error);
}

function isFormatError(error: string) {
  return zodIssues(error) !== null || /is not valid JSON|in JSON at position|^Unexpected (end|token)/.test(error);
}

function zodIssues(error: string): Array<{ code?: unknown; path?: unknown }> | null {
  if (!/^\s*\[\s*\{/.test(error)) return null;
  // 入库时只留前 2000 字，长的会被截断，截断的也还是校验错误
  if (!/"code"\s*:/.test(error)) return null;
  try {
    const parsed: unknown = JSON.parse(error);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** 能公开的报错特征：错误代码、HTTP 状态、网络错误编号、校验不过的字段。认不出时为空字符串，不带原文。 */
export function failureSignature(error: string): string {
  const reason = classifyFailure(error);
  if (reason === "format") {
    const issues = zodIssues(error);
    if (!issues) return "AI 返回的 JSON 读不出来";
    const issue = issues[0] ?? {};
    const path = Array.isArray(issue.path)
      ? issue.path.map((p) => (typeof p === "number" ? "[]" : SAFE_FIELDS.has(String(p)) ? `.${p}` : ".*")).join("").replace(/^\./, "")
      : "";
    const code = typeof issue.code === "string" && /^[a-z_]{1,40}$/.test(issue.code) ? issue.code : "invalid";
    return path ? `${code} @ ${path}` : code;
  }
  const code = error.match(/^(?:P\d{4}$|PrismaClient[A-Za-z]{1,40}Error$|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?=$|[:\s])|(?:Type|Reference|Range|Syntax)Error$)/)?.[0];
  if (code) return code.slice(0, 60);
  if (["quota", "auth", "rate_limit", "provider", "timeout"].includes(reason)) {
    const status = error.match(/\b[45]\d\d\b/)?.[0];
    if (status) return `HTTP ${status}`;
    return error.match(/\b(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|UND_ERR_[A-Z_]{1,30})\b/)?.[0] ?? "";
  }
  return "";
}

/** 一次操作的结果。who 和 ref 只在服务器上用来数人数，不输出。 */
export interface Outcome {
  at: Date;
  ok: boolean;
  who?: string | null;
  error?: string;
  model?: string | null;
}

export interface Incident {
  failures: Outcome[];
  successes: Outcome[];
  recoveredAt: Date | null;
}

/** 按时间顺序找出每一段「出事」：从连续失败的第一次开始，到恢复为止。 */
export function detectIncidents(
  outcomes: readonly Outcome[],
  now: Date,
  rule: { openAfter?: number; withinMs?: number } = {},
): Incident[] {
  const openAfter = rule.openAfter ?? OPEN_AFTER;
  const found: Incident[] = [];
  let open: Incident | null = null;
  let streak: Outcome[] = [];
  let recent: Outcome[] = [];
  const settle = (at: Date) => {
    if (!open?.successes.length) return;
    const quiet = at.getTime() - open.failures[open.failures.length - 1].at.getTime() >= RECOVER_QUIET_MS;
    if (open.successes.length < RECOVER_SUCCESSES && !quiet) return;
    open.recoveredAt = open.successes[0].at;
    open = null;
    streak = [];
    recent = [];
  };
  for (const outcome of [...outcomes].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    settle(outcome.at);
    if (open) {
      const current: Incident = open;
      if (outcome.ok) current.successes.push(outcome);
      else {
        current.failures.push(outcome);
        current.successes = [];
      }
      settle(outcome.at);
      continue;
    }
    recent = [...recent, outcome].slice(-RECENT);
    if (outcome.ok) {
      streak = [];
      continue;
    }
    streak = [...streak.filter((o) => !rule.withinMs || outcome.at.getTime() - o.at.getTime() <= rule.withinMs), outcome];
    const recentFailures = recent.filter((o) => !o.ok);
    const failures = streak.length >= openAfter ? streak : !rule.withinMs && recentFailures.length >= RECENT_FAILED ? recentFailures : null;
    if (failures) {
      open = { failures: [...failures], successes: [], recoveredAt: null };
      found.push(open);
    }
  }
  settle(now);
  return found;
}

export interface FunctionHealth {
  key: string;
  name: string;
  /** api：接口报错，没有成功记录可比，24 小时没再出现才算过去 */
  kind: "ai" | "job" | "api";
  lastSuccessAt: string | null;
  /** 最近一次失败，没到开单的次数也算 */
  lastFailureAt: string | null;
  /** 只有批改有：两周里自动重批都失败、现在还没有成绩的份数，这次没出事也算 */
  ungraded?: number;
  incident: {
    startedAt: string;
    lastFailureAt: string;
    /** 恢复后第一次成功的时间；null 表示还在出事 */
    recoveredAt: string | null;
    failures: number;
    affected: number | null;
    unit: string;
    /** 只有批改有：这些作业里现在还没有成绩的份数 */
    withoutScore: number | null;
    reasons: Array<{ reason: FailureReason; signature: string; count: number }>;
    models: string[];
  } | null;
}

export interface FeatureHealthReport {
  generatedAt: string;
  windowHours: number;
  gitSha: string;
  functions: FunctionHealth[];
}

function describe(incident: Incident, unit: string, withoutScore: number | null): FunctionHealth["incident"] {
  const reasons = new Map<string, { reason: FailureReason; signature: string; count: number }>();
  for (const { error = "" } of incident.failures) {
    const entry = { reason: classifyFailure(error), signature: failureSignature(error), count: 0 };
    const key = `${entry.reason}|${entry.signature}`;
    const row = reasons.get(key) ?? entry;
    row.count++;
    reasons.set(key, row);
  }
  const people = new Set(incident.failures.flatMap((f) => (f.who ? [f.who] : [])));
  return {
    startedAt: incident.failures[0].at.toISOString(),
    lastFailureAt: incident.failures[incident.failures.length - 1].at.toISOString(),
    recoveredAt: incident.recoveredAt?.toISOString() ?? null,
    failures: incident.failures.length,
    affected: people.size || null,
    unit,
    withoutScore,
    reasons: [...reasons.values()].sort((a, b) => b.count - a.count).slice(0, 5),
    // 模型名老师可以自己填，只留像模型名的
    models: [...new Set(incident.failures.flatMap((f) => (f.model && /^[A-Za-z0-9][\w.:/-]{0,60}$/.test(f.model) ? [f.model] : [])))].slice(0, 5),
  };
}

/** 同一个功能有两条线（AI 调用、后台任务）时合成一次：有没好的只说没好的 */
function mergeIncidents(incidents: Incident[]): Incident | undefined {
  const open = incidents.filter((i) => !i.recoveredAt);
  const told = open.length ? open : incidents;
  if (told.length < 2) return told[0];
  return {
    failures: told.flatMap((i) => i.failures).sort((a, b) => a.at.getTime() - b.at.getTime()),
    successes: [],
    recoveredAt: open.length ? null : new Date(Math.max(...told.map((i) => i.recoveredAt!.getTime()))),
  };
}

function metaOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

interface RunRow {
  feature: string;
  status: string;
  createdAt: Date;
  userId: string;
  model: string;
  error: string | null;
  metadata: unknown;
}

/** 把一条条 AI 调用合成一次次操作，按功能分开 */
function outcomesOfRuns(runs: readonly RunRow[]) {
  const byFunction = new Map<string, Outcome[]>();
  const bySource = new Map<string, number>();
  for (const run of runs) {
    const key = functionOfRun(run);
    if (!key) continue;
    const meta = metaOf(run.metadata);
    const ok = run.status === "succeeded";
    // 学生说到一半关掉页面，这次调用没人收尾，5 分钟后被标成卡住；真卡住的流式对话 30 秒就会记成超时
    if (!ok && meta.streaming === true && run.error?.startsWith("STUCK_TIMEOUT")) continue;
    const list = byFunction.get(key) ?? [];
    byFunction.set(key, list);
    const sourceId = typeof meta.sourceId === "string" ? meta.sourceId : null;
    const outcome: Outcome = { at: run.createdAt, ok, who: key === "import" ? sourceId ?? `${run.userId}|${run.createdAt.getTime()}` : run.userId, error: run.error ?? "", model: run.model };

    if (meta.fallback === true || meta.streamingFallback === true) {
      const primary = list.findLastIndex((o) => !o.ok && (o.who === outcome.who || o.who?.startsWith(`${run.userId}|`))
        && run.createdAt.getTime() - o.at.getTime() <= FALLBACK_PAIR_MS);
      if (primary >= 0) {
        // 备用模型答上了，这次操作就是成功；也没答上，算一次失败，原因看主模型
        if (ok) list[primary] = { ...outcome, at: list[primary].at };
        continue;
      }
    }
    const earlier = sourceId ? bySource.get(sourceId) : undefined;
    if (earlier !== undefined && run.createdAt.getTime() - list[earlier].at.getTime() <= SOURCE_PAIR_MS) {
      list[earlier] = { ...outcome, at: list[earlier].at };
      continue;
    }
    if (sourceId) bySource.set(sourceId, list.length);
    list.push(outcome);
  }
  return byFunction;
}

export async function getFeatureHealth(options: { now?: Date } = {}): Promise<FeatureHealthReport> {
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - WINDOW_HOURS * 60 * MINUTE);

  const [runs, jobs, gradingRuns] = await Promise.all([
    prisma.aiRun.findMany({
      where: { feature: { in: AI_FEATURES }, status: { in: ["succeeded", "failed"] }, createdAt: { gte: since } },
      select: { feature: true, status: true, createdAt: true, userId: true, model: true, error: true, metadata: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.asyncJob.findMany({
      where: { type: { in: Object.keys(JOB_FUNCTION) as AsyncJobType[] }, status: { in: ["succeeded", "failed"] }, completedAt: { gte: since } },
      select: { id: true, type: true, status: true, completedAt: true, entityId: true, createdBy: true, error: true },
      orderBy: { completedAt: "asc" },
    }),
    prisma.aiRun.findMany({
      where: { feature: { in: GRADING_FEATURES }, status: "failed", createdAt: { gte: since } },
      select: { model: true, error: true, metadata: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  const byFunction = outcomesOfRuns(runs);

  // 测验批改只留下「没批完」，AI 服务的报错在任务里也没有状态码；看不出原因时，去那份作业的 AI 调用记录里找
  const gradingCause = new Map<string, { error: string; model: string }>();
  for (const run of gradingRuns) {
    const submissionId = metaOf(run.metadata).submissionId;
    if (typeof submissionId === "string") gradingCause.set(submissionId, { error: run.error ?? "", model: run.model });
  }
  /** 后台任务单独一条线：成功的也要算，不然几次不相干的程序错会被当成连续失败；放进 AI 那条线又会盖住 AI 的失败 */
  const byJob = new Map<string, Outcome[]>();
  for (const job of jobs) {
    const key = JOB_FUNCTION[job.type];
    if (!key || !job.completedAt) continue;
    const ok = job.status === "succeeded";
    let error = job.error ?? "";
    if (key !== "grading" && !ok && !JOB_DEFECTS.includes(classifyFailure(error))) continue;
    const cause = job.entityId ? gradingCause.get(job.entityId) : undefined;
    if (cause?.error && classifyFailure(error) === "other") error = cause.error;
    const who = key === "prep_tools" ? job.createdBy : job.entityId ?? job.id;
    byJob.set(key, [...(byJob.get(key) ?? []), { at: job.completedAt, ok, who, error, model: cause?.model }]);
  }

  const functions: FunctionHealth[] = [];
  for (const watched of WATCHED_FUNCTIONS) {
    const lines = [byFunction.get(watched.key), byJob.get(watched.key)].flatMap((o) => (o ? [o] : []));
    if (!lines.length) continue;
    const found = lines.map((o) => detectIncidents(o, now, { openAfter: watched.openAfter }));
    let incident = mergeIncidents(found.flatMap((incidents) => incidents.slice(-1)));
    let withoutScore: number | null = null;
    if (incident && watched.key === "grading") {
      // 两次检查之间批改可能坏了又好、好了又坏，每一份没批成的都要交代，不能只说最后一段
      incident = { ...incident, failures: found.flat().flatMap((i) => i.failures) };
      withoutScore = await countWithoutScore(incident);
    }
    const latest = (outcomes: Outcome[], ok: boolean) => {
      const at = Math.max(...outcomes.filter((o) => o.ok === ok).map((o) => o.at.getTime()), 0);
      return at ? new Date(at).toISOString() : null;
    };
    functions.push({
      key: watched.key,
      name: watched.name,
      kind: watched.key === "grading" ? "job" : "ai",
      // 批改以外的后台任务会接住 AI 的失败、照样标成功，所以任务成功证明不了 AI 好了
      lastSuccessAt: latest((watched.key === "grading" ? byJob : byFunction).get(watched.key) ?? [], true),
      lastFailureAt: latest(lines.flat(), false),
      ...(watched.key === "grading" ? { ungraded: await countUngraded(now) } : {}),
      incident: incident ? describe(incident, watched.unit, withoutScore) : null,
    });
  }

  const byRoute = new Map<string, Outcome[]>();
  for (const failure of listServerFailures(since)) {
    byRoute.set(failure.route, [...(byRoute.get(failure.route) ?? []), { at: new Date(failure.at), ok: false, error: failure.code }]);
  }
  for (const [route, outcomes] of byRoute) {
    const incident = detectIncidents(outcomes, now, { withinMs: API_WITHIN_MS }).at(-1);
    functions.push({
      key: `api:${route}`,
      name: ROUTE_NAMES[route] ?? `接口 ${route}`,
      kind: "api",
      lastSuccessAt: null,
      lastFailureAt: new Date(Math.max(...outcomes.map((o) => o.at.getTime()))).toISOString(),
      incident: incident ? describe(incident, "人", null) : null,
    });
  }

  return { generatedAt: now.toISOString(), windowHours: WINDOW_HOURS, gitSha: deploymentIdentity().gitSha, functions };
}

async function countUngraded(now: Date) {
  const jobs = await prisma.asyncJob.findMany({
    where: { type: "submission_grade", status: "failed", completedAt: { gte: new Date(now.getTime() - UNGRADED_DAYS * 24 * 60 * MINUTE) } },
    select: { entityId: true },
  });
  return countNotGraded(jobs.flatMap((job) => job.entityId ?? []));
}

function countWithoutScore(incident: Incident) {
  return countNotGraded(incident.failures.flatMap((f) => f.who ?? []));
}

async function countNotGraded(submissionIds: string[]) {
  const ids = [...new Set(submissionIds)];
  return prisma.submission.count({ where: { id: { in: ids }, deletedAt: null, status: { not: "graded" } } });
}

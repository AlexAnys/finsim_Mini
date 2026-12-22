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
  aiFeatures?: AIFeature[];
  jobTypes?: AsyncJobType[];
  /** 连续失败几次算出事，默认 3 */
  openAfter?: number;
  unit: "人" | "份作业" | "个任务";
}

/**
 * 盯哪些功能：老师建任务 → 学生作答 → AI 批改 → 结果回到老师这条主线。
 * 一次失败只算在一个功能上：批改看后台任务，不再重复数它里面的 AI 调用。
 */
export const WATCHED_FUNCTIONS: readonly WatchedFunction[] = [
  { key: "chat", name: "学生模拟对话", aiFeatures: ["simulation"], unit: "人" },
  // 批改任务标为失败时，已经自动重批满 3 次（async-job.service），一份就算连续失败
  { key: "grading", name: "作业批改", jobTypes: ["submission_grade"], openAfter: 1, unit: "份作业" },
  { key: "buddy", name: "学习伙伴", aiFeatures: ["studyBuddyReply"], unit: "人" },
  { key: "task_draft", name: "老师用 AI 出题", aiFeatures: ["taskDraft", "quizDraft", "subjectiveDraft"], unit: "人" },
  { key: "import", name: "导入题目和素材", jobTypes: ["task_import_parse", "knowledge_source_ingest"], unit: "个任务" },
  { key: "prep_tools", name: "AI 备课工具", jobTypes: ["ai_work_assistant"], unit: "个任务" },
  { key: "insights", name: "数据洞察", aiFeatures: ["insights", "weeklyInsight"], unit: "人" },
];

const GRADING_FEATURES: AIFeature[] = ["evaluation", "quizGrade", "subjectiveGrade"];

/** 接口的中文名；没列出的用路径 */
const ROUTE_NAMES: Record<string, string> = {
  unknown: "没认出来的接口",
  "/api/submissions": "学生交卷",
  "/api/ai/chat": "学生模拟对话的接口",
  "/api/lms/tasks/[id]/adaptive-quiz/next": "自适应测验取下一题",
};

const MINUTE = 60_000;
const WINDOW_HOURS = 24;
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
  if (/^P\d{4}$|^Invalid `.*prisma|^PrismaClient/.test(error)) return "database";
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
  const code = error.match(/^(?:P\d{4}$|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?=$|[:\s])|(?:Type|Reference|Range|Syntax)Error$)/)?.[0];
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

const metaOf = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

export async function getFeatureHealth(options: { now?: Date } = {}): Promise<FeatureHealthReport> {
  const now = options.now ?? new Date();
  const since = new Date(now.getTime() - WINDOW_HOURS * 60 * MINUTE);
  const aiFeatures = WATCHED_FUNCTIONS.flatMap((f) => f.aiFeatures ?? []);
  const jobTypes = WATCHED_FUNCTIONS.flatMap((f) => f.jobTypes ?? []);

  const [runs, jobs, gradingRuns] = await Promise.all([
    prisma.aiRun.findMany({
      where: { feature: { in: aiFeatures }, status: { in: ["succeeded", "failed"] }, createdAt: { gte: since } },
      select: { feature: true, status: true, createdAt: true, userId: true, model: true, error: true, metadata: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.asyncJob.findMany({
      where: { type: { in: jobTypes }, status: { in: ["succeeded", "failed"] }, completedAt: { gte: since } },
      select: { id: true, type: true, status: true, completedAt: true, entityId: true, error: true },
      orderBy: { completedAt: "asc" },
    }),
    prisma.aiRun.findMany({
      where: { feature: { in: GRADING_FEATURES }, status: "failed", createdAt: { gte: since } },
      select: { model: true, error: true, metadata: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  const byFeature = new Map<string, Outcome[]>();
  for (const run of runs) {
    const meta = metaOf(run.metadata);
    if (meta.probe) continue; // 老师在设置里点「测试连接」，填错了失败很正常
    const list = byFeature.get(run.feature) ?? [];
    byFeature.set(run.feature, list);
    const outcome: Outcome = { at: run.createdAt, ok: run.status === "succeeded", who: run.userId, error: run.error ?? "", model: run.model };
    const primary = meta.fallback === true || meta.streamingFallback === true
      ? list.findLastIndex((o) => o.who === run.userId && run.createdAt.getTime() - o.at.getTime() <= FALLBACK_PAIR_MS)
      : -1;
    // 备用模型答上了，这次操作就是成功；也没答上，算一次失败，原因看主模型
    if (primary >= 0 && !list[primary].ok) list[primary] = outcome.ok ? { ...outcome, at: list[primary].at } : list[primary];
    else list.push(outcome);
  }

  // 测验批改只留下「没批完」，AI 服务的报错在任务里也没有状态码；看不出原因时，去那份作业的 AI 调用记录里找
  const gradingCause = new Map<string, { error: string; model: string }>();
  for (const run of gradingRuns) {
    const submissionId = metaOf(run.metadata).submissionId;
    if (typeof submissionId === "string") gradingCause.set(submissionId, { error: run.error ?? "", model: run.model });
  }

  const functions: FunctionHealth[] = [];
  for (const watched of WATCHED_FUNCTIONS) {
    const outcomes: Outcome[] = (watched.aiFeatures ?? []).flatMap((f) => byFeature.get(f) ?? []);
    for (const job of jobs) {
      if (!watched.jobTypes?.includes(job.type) || !job.completedAt) continue;
      const cause = job.entityId ? gradingCause.get(job.entityId) : undefined;
      const error = job.error ?? "";
      outcomes.push({
        at: job.completedAt,
        ok: job.status === "succeeded",
        who: job.entityId ?? job.id,
        error: cause?.error && classifyFailure(error) === "other" ? cause.error : error,
        model: cause?.model,
      });
    }
    if (!outcomes.length) continue;
    const incident = detectIncidents(outcomes, now, { openAfter: watched.openAfter }).at(-1);
    const lastSuccess = Math.max(...outcomes.filter((o) => o.ok).map((o) => o.at.getTime()), 0);
    functions.push({
      key: watched.key,
      name: watched.name,
      kind: watched.jobTypes ? "job" : "ai",
      lastSuccessAt: lastSuccess ? new Date(lastSuccess).toISOString() : null,
      incident: incident
        ? describe(incident, watched.unit, watched.key === "grading" ? await countWithoutScore(incident) : null)
        : null,
    });
  }

  const byRoute = new Map<string, Outcome[]>();
  for (const failure of listServerFailures(since)) {
    byRoute.set(failure.route, [...(byRoute.get(failure.route) ?? []), { at: new Date(failure.at), ok: false, error: failure.code }]);
  }
  for (const [route, outcomes] of byRoute) {
    const incident = detectIncidents(outcomes, now, { withinMs: API_WITHIN_MS }).at(-1);
    if (!incident) continue;
    functions.push({
      key: `api:${route}`,
      name: ROUTE_NAMES[route] ?? `接口 ${route}`,
      kind: "api",
      lastSuccessAt: null,
      incident: describe(incident, "人", null),
    });
  }

  return { generatedAt: now.toISOString(), windowHours: WINDOW_HOURS, gitSha: deploymentIdentity().gitSha, functions };
}

async function countWithoutScore(incident: Incident) {
  const ids = [...new Set(incident.failures.flatMap((f) => (f.who ? [f.who] : [])))];
  return prisma.submission.count({ where: { id: { in: ids }, deletedAt: null, status: { not: "graded" } } });
}

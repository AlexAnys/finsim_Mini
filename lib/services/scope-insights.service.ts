import { createHash } from "crypto";
import { z } from "zod";
import type { Prisma, TaskType } from "@prisma/client";
import { type DeidStudent, createDeidSession, refCode, stripRefCodes, truncateDeidentified } from "@/lib/ai/deidentify";
import { prisma } from "@/lib/db/prisma";
import { LOW_SCORE_PERCENT, roundTo, scorePercent } from "@/lib/metrics/scores";
import { assertAiFeatureCooldown } from "./ai-throttle.service";
import { aiGenerateJSON } from "./ai.service";
import {
  buildScopeInsightsDiagnosisPrompt,
  buildScopeInsightsAdvicePrompt,
  SCOPE_INSIGHTS_DIAGNOSIS_PROMPT_VERSION,
  SCOPE_INSIGHTS_ADVICE_PROMPT_VERSION,
} from "@/lib/ai/prompts/scope-insights";
import { isRiskChapter } from "./analytics-v2.service";

export interface ScopeKey {
  courseId: string;
  chapterId?: string;
  sectionId?: string;
  classIds?: string[];
  taskType?: TaskType;
  taskInstanceId?: string;
}

export interface TranscriptExcerpt {
  role: "student" | "assistant" | "ai";
  content: string;
  mood?: string | null;
}

export interface ScopeSimulationHighlight {
  studentId: string;
  studentName: string;
  submissionId: string;
  taskInstanceId: string;
  taskTitle: string;
  score: number;
  maxScore: number;
  normalizedScore: number;
  transcript: TranscriptExcerpt[];
  reason: string;
}

export interface ScopeSimulationIssueEvidence {
  studentId: string;
  studentName: string;
  submissionId: string;
  taskInstanceId: string;
  transcriptExcerpt: string;
  rubricCriterion: string;
  score: number;
}

export interface ScopeSimulationIssue {
  title: string;
  description: string;
  frequency: number;
  relatedCriterion: string;
  evidence: ScopeSimulationIssueEvidence[];
}

export interface ScopeSimulationInsight {
  scope: ScopeKey;
  generatedAt: string;
  highlights: ScopeSimulationHighlight[];
  commonIssues: ScopeSimulationIssue[];
  source: "cache" | "fresh" | "fallback";
  staleAt?: string;
  notice?: string;
}

export interface AdviceKnowledgeGoal {
  point: string;
  evidence: string;
}

export interface AdvicePedagogyAdvice {
  method: string;
  evidence: string;
}

export interface AdviceFocusGroup {
  group: string;
  action: string;
  studentIds: string[];
  evidence: string;
}

export interface AdviceNextStep {
  step: string;
  evidence: string;
}

export interface ScopeTeachingAdvice {
  scope: ScopeKey;
  generatedAt: string;
  source: "fresh" | "cache" | "fallback";
  knowledgeGoals: AdviceKnowledgeGoal[];
  /** 技能 / 能力目标（与 knowledgeGoals 同结构，前端把两者并入"学习目标"列） */
  skillGoals: AdviceKnowledgeGoal[];
  pedagogyAdvice: AdvicePedagogyAdvice[];
  focusGroups: AdviceFocusGroup[];
  nextSteps: AdviceNextStep[];
  notice?: string;
  staleAt?: string;
}

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const HIGHLIGHTS_TARGET = 4;
const HIGHLIGHTS_PER_TASK_CAP = 2;
const TRANSCRIPT_MAX_PER_HIGHLIGHT = 3;
const ISSUE_LOW_SCORE_THRESHOLD = LOW_SCORE_PERCENT / 100;
const ISSUE_TOP_K = 3;
const ISSUE_EVIDENCE_PER_ISSUE = 5;

const POSITIVE_MOODS = new Set(["positive", "happy", "satisfied", "interested", "excited", "calm"]);

export function computeScopeHash(scope: ScopeKey): string {
  const normalized = {
    courseId: scope.courseId,
    chapterId: scope.chapterId ?? null,
    sectionId: scope.sectionId ?? null,
    classIds: scope.classIds && scope.classIds.length > 0 ? [...scope.classIds].sort() : null,
    taskType: scope.taskType ?? null,
    taskInstanceId: scope.taskInstanceId ?? null,
  };
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

export async function getScopeSimulationInsights(
  scope: ScopeKey,
  options?: { forceFresh?: boolean; teacherId?: string },
): Promise<ScopeSimulationInsight> {
  const scopeHash = computeScopeHash(scope);
  const now = new Date();
  const cacheCutoff = new Date(now.getTime() - CACHE_TTL_MS);

  if (options?.forceFresh && options.teacherId) {
    assertAiFeatureCooldown(options.teacherId, `scopeInsights:${scopeHash}`);
  }

  if (!options?.forceFresh) {
    const cached = await prisma.analysisReport.findFirst({
      where: { scopeHash, createdAt: { gt: cacheCutoff } },
      orderBy: { createdAt: "desc" },
      select: { scopeSummary: true, createdAt: true },
    });
    if (cached?.scopeSummary) {
      const parsed = parseCachedScopeSummary(cached.scopeSummary);
      if (parsed) {
        const needsNameFix = parsed.commonIssues.some((issue) => isUuidString(issue.relatedCriterion));
        const fixed = needsNameFix
          ? await normalizeIssueCriterionNames(scope, parsed.commonIssues)
          : parsed.commonIssues;
        return {
          ...parsed,
          commonIssues: fixed,
          scope,
          source: "cache",
          staleAt: new Date(cached.createdAt.getTime() + CACHE_TTL_MS).toISOString(),
        };
      }
    }
  }

  const fresh = await buildScopeSimulationInsightFresh(scope, now, options?.teacherId);

  const existing = await prisma.analysisReport.findFirst({
    where: { scopeHash },
    orderBy: { createdAt: "desc" },
    select: { id: true, scopeSummary: true },
  });
  const previousScopeSummary =
    existing?.scopeSummary && typeof existing.scopeSummary === "object" && !Array.isArray(existing.scopeSummary)
      ? (existing.scopeSummary as Record<string, unknown>)
      : {};
  const mergedSummary = {
    ...previousScopeSummary,
    ...serializeScopeSummary(fresh),
  };
  if (existing) {
    await prisma.analysisReport.update({
      where: { id: existing.id },
      data: {
        scopeSummary: mergedSummary as unknown as Prisma.InputJsonValue,
        studentCount: fresh.highlights.length,
        createdAt: now,
      },
    });
  } else {
    await prisma.analysisReport.create({
      data: {
        scopeHash,
        scopeSummary: mergedSummary as unknown as Prisma.InputJsonValue,
        createdBy: options?.teacherId ?? "system",
        studentCount: fresh.highlights.length,
        report: { kind: "scope_simulation_insight" } as Prisma.InputJsonValue,
        createdAt: now,
      },
    });
  }

  return {
    ...fresh,
    staleAt: new Date(now.getTime() + CACHE_TTL_MS).toISOString(),
  };
}

function buildInstanceWhere(scope: ScopeKey): Prisma.TaskInstanceWhereInput {
  return {
    courseId: scope.courseId,
    status: { not: "draft" },
    ...(scope.chapterId && { chapterId: scope.chapterId }),
    ...(scope.sectionId && { sectionId: scope.sectionId }),
    ...(scope.classIds && scope.classIds.length > 0 ? { classId: { in: scope.classIds } } : {}),
    ...(scope.taskType && { taskType: scope.taskType }),
    ...(scope.taskInstanceId && { id: scope.taskInstanceId }),
  };
}

async function buildScopeSimulationInsightFresh(
  scope: ScopeKey,
  now: Date,
  teacherId: string | undefined,
): Promise<ScopeSimulationInsight> {
  const instanceWhere: Prisma.TaskInstanceWhereInput = {
    ...buildInstanceWhere(scope),
    taskType: "simulation",
  };
  const instances = await prisma.taskInstance.findMany({
    where: instanceWhere,
    select: { id: true, title: true },
  });
  const instanceIds = instances.map((i) => i.id);
  const instanceTitleById = new Map(instances.map((i) => [i.id, i.title]));

  if (instanceIds.length === 0) {
    return {
      scope,
      generatedAt: now.toISOString(),
      highlights: [],
      commonIssues: [],
      source: "fresh",
    };
  }

  const submissions = await prisma.submission.findMany({
    where: {
      taskInstanceId: { in: instanceIds },
      taskType: "simulation",
      status: "graded",
      deletedAt: null,
    },
    select: {
      id: true,
      studentId: true,
      taskInstanceId: true,
      score: true,
      maxScore: true,
      student: { select: { id: true, name: true } },
      simulationSubmission: { select: { transcript: true, evaluation: true } },
      taskSnapshot: true,
    },
    orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
    distinct: ["studentId", "taskInstanceId"],
  });

  const criterionNameMap = await loadCriterionNameMap(instanceIds);

  if (submissions.length === 0) {
    return {
      scope,
      generatedAt: now.toISOString(),
      highlights: [],
      commonIssues: [],
      source: "fresh",
    };
  }

  type ScoredRow = {
    submissionId: string;
    studentId: string;
    studentName: string;
    taskInstanceId: string;
    taskTitle: string;
    score: number;
    maxScore: number;
    normalizedScore: number;
    transcript: TranscriptExcerpt[];
    rubric: Array<{ criterionId: string; criterionName: string; score: number; maxScore: number; comment: string | null }>;
  };
  const scored: ScoredRow[] = [];

  for (const s of submissions) {
    if (s.taskInstanceId === null) continue;
    const taskInstanceId = s.taskInstanceId;
    const normalized = scorePercent(s.score, s.maxScore);
    if (normalized === null) continue;
    const transcript = extractStudentTranscript(s.simulationSubmission?.transcript);
    const rawRubric = extractRubricBreakdown(s.simulationSubmission?.evaluation);
    const submissionNames = snapshotCriterionNames(s.taskSnapshot);
    const effectiveNames = new Map([...criterionNameMap, ...submissionNames]);
    const rubric = rawRubric.map((r) => ({
      ...r,
      criterionName: resolveCriterionName(r.criterionId, r.criterionName, effectiveNames),
    }));
    scored.push({
      submissionId: s.id,
      studentId: s.studentId,
      studentName: s.student.name,
      taskInstanceId,
      taskTitle: instanceTitleById.get(taskInstanceId) ?? "未命名任务",
      score: Number(s.score),
      maxScore: Number(s.maxScore),
      normalizedScore: roundTo(normalized, 1),
      transcript,
      rubric,
    });
  }

  const highlights = pickHighlights(scored);
  const commonIssues = await pickCommonIssues(scored, teacherId, submissions.map((row) => row.student), scope.courseId);

  return {
    scope,
    generatedAt: now.toISOString(),
    highlights,
    commonIssues: commonIssues.issues,
    source: commonIssues.fellBack ? "fallback" : "fresh",
    notice: commonIssues.fellBack ? commonIssues.notice : undefined,
  };
}

function pickHighlights(scored: Array<{
  submissionId: string;
  studentId: string;
  studentName: string;
  taskInstanceId: string;
  taskTitle: string;
  score: number;
  maxScore: number;
  normalizedScore: number;
  transcript: TranscriptExcerpt[];
}>): ScopeSimulationHighlight[] {
  const sorted = [...scored].sort((a, b) => b.normalizedScore - a.normalizedScore);
  const perTaskCount = new Map<string, number>();
  const out: ScopeSimulationHighlight[] = [];
  for (const row of sorted) {
    if (out.length >= HIGHLIGHTS_TARGET) break;
    const used = perTaskCount.get(row.taskInstanceId) ?? 0;
    if (used >= HIGHLIGHTS_PER_TASK_CAP) continue;
    perTaskCount.set(row.taskInstanceId, used + 1);
    out.push({
      studentId: row.studentId,
      studentName: row.studentName,
      submissionId: row.submissionId,
      taskInstanceId: row.taskInstanceId,
      taskTitle: row.taskTitle,
      score: row.score,
      maxScore: row.maxScore,
      normalizedScore: row.normalizedScore,
      transcript: row.transcript.slice(0, TRANSCRIPT_MAX_PER_HIGHLIGHT),
      reason: `${row.studentName} 在「${row.taskTitle}」中得分 ${row.score}/${row.maxScore}（${row.normalizedScore}%），对话亮点见证据。`,
    });
  }
  return out;
}

const ISSUE_FALLBACK_NOTICE = "AI 暂时没有生成成功，下面是按评分自动归纳的固定提示，不是 AI 写的。请稍后点「重新生成」或扩大筛选范围。";

async function pickCommonIssues(
  scored: Array<{
    submissionId: string;
    studentId: string;
    studentName: string;
    taskInstanceId: string;
    taskTitle: string;
    transcript: TranscriptExcerpt[];
    rubric: Array<{ criterionId: string; criterionName: string; score: number; maxScore: number; comment: string | null }>;
  }>,
  teacherId: string | undefined,
  roster: DeidStudent[],
  courseId: string,
): Promise<{ issues: ScopeSimulationIssue[]; fellBack: boolean; notice?: string }> {
  type LowItem = {
    criterionId: string;
    criterionName: string;
    studentId: string;
    studentName: string;
    submissionId: string;
    taskInstanceId: string;
    score: number;
    maxScore: number;
    comment: string | null;
    transcriptExcerpt: string;
  };
  const toEvidence = (item: LowItem): ScopeSimulationIssueEvidence => ({
    studentId: item.studentId,
    studentName: item.studentName,
    submissionId: item.submissionId,
    taskInstanceId: item.taskInstanceId,
    transcriptExcerpt: item.transcriptExcerpt.slice(0, 200),
    rubricCriterion: item.criterionName,
    score: Math.round((item.score / item.maxScore) * 100),
  });
  const lowItems: LowItem[] = [];
  for (const row of scored) {
    for (const r of row.rubric) {
      if (r.maxScore <= 0) continue;
      if (r.score / r.maxScore >= ISSUE_LOW_SCORE_THRESHOLD) continue;
      lowItems.push({
        criterionId: r.criterionId,
        criterionName: r.criterionName,
        studentId: row.studentId,
        studentName: row.studentName,
        submissionId: row.submissionId,
        taskInstanceId: row.taskInstanceId,
        score: r.score,
        maxScore: r.maxScore,
        comment: r.comment,
        transcriptExcerpt: row.transcript[0]?.content ?? "",
      });
    }
  }

  // 没有低分维度就是没有共性问题：返回空列表，不要塞一条“暂无”占位，否则角标会写 1（体检 4-11）
  if (lowItems.length === 0) return { issues: [], fellBack: false };

  const groupedByCriterion = new Map<string, LowItem[]>();
  for (const item of lowItems) {
    const arr = groupedByCriterion.get(item.criterionId) ?? [];
    if (!arr.some((existing) => existing.studentId === item.studentId)) arr.push(item);
    groupedByCriterion.set(item.criterionId, arr);
  }

  const topGroups = Array.from(groupedByCriterion.values())
    .sort((a, b) => b.length - a.length)
    .slice(0, ISSUE_TOP_K);

  if (!teacherId) {
    return {
      issues: topGroups.map((items) => ({
        title: `${items[0].criterionName} 维度需关注`,
        description: `该维度共 ${items.length} 个学生得分低于 60%，建议在课堂讲解或补充练习中加强。`,
        frequency: items.length,
        relatedCriterion: items[0].criterionName,
        evidence: items.slice(0, ISSUE_EVIDENCE_PER_ISSUE).map(toEvidence),
      })),
      fellBack: true,
      notice: "未提供教师 ID 以调用 AI 聚合，已显示启发式分组结果。",
    };
  }

  const session = createDeidSession(roster);
  const restore = (text: string) => stripRefCodes(session.restore(text));
  const evidenceById = new Map<string, LowItem>();
  const sampleGroups = topGroups.map((items) => ({
    criterion: items[0].criterionName,
    studentCount: items.length,
    samples: items.filter((item) => item.criterionName === items[0].criterionName).slice(0, ISSUE_EVIDENCE_PER_ISSUE),
  }));
  const total = sampleGroups.reduce((sum, group) => sum + group.samples.length, 0);
  const llmInput = sampleGroups.map((group, idx) => ({
    index: idx + 1,
    criterion: session.sanitize(group.criterion),
    studentCount: group.studentCount,
    samples: group.samples.map((item) => {
      const evidenceId = refCode("EV", evidenceById.size, total);
      evidenceById.set(evidenceId, item);
      return {
        evidenceId,
        student: session.aliasOf(item.studentId),
        score: Math.round((item.score / item.maxScore) * 100),
        comment: session.sanitize(item.comment ?? "", item.studentId),
        transcriptExcerpt: truncateDeidentified(session.sanitize(item.transcriptExcerpt, item.studentId), 200),
      };
    }),
  }));

  const builtDiagnosis = buildScopeInsightsDiagnosisPrompt({
    llmInputJson: JSON.stringify(llmInput, null, 2),
  });
  const systemPrompt = builtDiagnosis.systemPrompt;
  const userPrompt = builtDiagnosis.userPrompt;

  const schema = z.object({
    commonIssues: z.array(
      z.object({
        title: z.string(),
        description: z.string(),
        frequency: z.number(),
        relatedCriterion: z.string(),
        evidenceIds: z.array(z.string()),
      }),
    ),
  });

  try {
    const ai = await aiGenerateJSON("insights", teacherId, systemPrompt, userPrompt, schema, 1, { promptVersion: SCOPE_INSIGHTS_DIAGNOSIS_PROMPT_VERSION, metadata: { tool: "commonIssues", courseId } });
    const issues: ScopeSimulationIssue[] = [];
    const sentItems = [...evidenceById.values()];
    for (const issue of ai.commonIssues) {
      const cited = [...new Set(issue.evidenceIds)]
        .map((id) => evidenceById.get(id))
        .filter((item): item is LowItem => item !== undefined);
      // 维度不在本次样本中时，只能从有效证据推回维度，不能采信模型编的名称。
      const matches = (item: LowItem) => session.sanitize(item.criterionName) === issue.relatedCriterion;
      const criterion = (cited.find(matches) ?? sentItems.find(matches) ?? cited[0])?.criterionName;
      if (criterion === undefined) continue;
      const matching = cited.filter((item) => item.criterionName === criterion);
      const evidence = matching.length ? matching : sentItems.filter((item) => item.criterionName === criterion);
      issues.push({
        title: restore(issue.title).slice(0, 30),
        description: restore(issue.description).slice(0, 200),
        frequency: new Set(lowItems.filter((item) => item.criterionName === criterion).map((item) => item.studentId)).size,
        relatedCriterion: criterion,
        evidence: evidence.slice(0, ISSUE_EVIDENCE_PER_ISSUE).map(toEvidence),
      });
      if (issues.length === 4) break;
    }
    if (ai.commonIssues.length && !issues.length) throw new Error("共性问题缺少可核对的证据");
    return { issues, fellBack: false };
  } catch (err) {
    console.error("[scope-insights] AI commonIssues fallback:", err);
    return {
      issues: topGroups.map((items) => ({
        title: `${items[0].criterionName} 维度需关注`,
        description: `该维度共 ${items.length} 个学生得分低于 60%。AI 未生成具体描述，建议查看证据后人工归纳。`,
        frequency: items.length,
        relatedCriterion: items[0].criterionName,
        evidence: items.slice(0, ISSUE_EVIDENCE_PER_ISSUE).map(toEvidence),
      })),
      fellBack: true,
      notice: ISSUE_FALLBACK_NOTICE,
    };
  }
}

function extractStudentTranscript(raw: unknown): TranscriptExcerpt[] {
  if (!Array.isArray(raw)) return [];
  const out: TranscriptExcerpt[] = [];
  for (const turn of raw) {
    if (!turn || typeof turn !== "object") continue;
    const r = turn as Record<string, unknown>;
    const role = typeof r.role === "string" ? r.role : null;
    const rawContent = typeof r.content === "string" ? r.content : typeof r.text === "string" ? r.text : "";
    const content = rawContent.trim();
    if (!role || !content) continue;
    if (content.length < 15) continue;
    if (role !== "student" && role !== "user") continue;
    const moodRaw = typeof r.mood === "string" ? r.mood : null;
    if (out.length < TRANSCRIPT_MAX_PER_HIGHLIGHT * 2) {
      out.push({
        role: "student",
        content,
        ...(moodRaw ? { mood: moodRaw } : {}),
      });
    }
  }
  if (out.length > TRANSCRIPT_MAX_PER_HIGHLIGHT) {
    const positives = out.filter((t) => typeof t.mood === "string" && POSITIVE_MOODS.has(t.mood.toLowerCase()));
    if (positives.length >= TRANSCRIPT_MAX_PER_HIGHLIGHT) return positives.slice(0, TRANSCRIPT_MAX_PER_HIGHLIGHT);
  }
  return out.slice(0, TRANSCRIPT_MAX_PER_HIGHLIGHT);
}

function extractRubricBreakdown(
  raw: unknown,
): Array<{ criterionId: string; criterionName: string; score: number; maxScore: number; comment: string | null }> {
  if (!raw || typeof raw !== "object") return [];
  const obj = raw as Record<string, unknown>;
  const breakdown = obj.rubricBreakdown;
  if (!Array.isArray(breakdown)) return [];
  const out: Array<{ criterionId: string; criterionName: string; score: number; maxScore: number; comment: string | null }> = [];
  for (const entry of breakdown) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const criterionId = typeof e.criterionId === "string" ? e.criterionId : null;
    if (!criterionId) continue;
    const criterionName =
      typeof e.criterionName === "string"
        ? e.criterionName
        : typeof e.name === "string"
          ? (e.name as string)
          : criterionId;
    const score = numericField(e.score);
    const maxScore = numericField(e.maxScore);
    if (score === null || maxScore === null) continue;
    out.push({
      criterionId,
      criterionName,
      score,
      maxScore,
      comment: typeof e.comment === "string" ? e.comment : null,
    });
  }
  return out;
}

function numericField(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function serializeScopeSummary(insight: ScopeSimulationInsight) {
  return {
    generatedAt: insight.generatedAt,
    highlights: insight.highlights,
    commonIssues: insight.commonIssues,
    source: insight.source,
    notice: insight.notice ?? null,
  };
}

function parseCachedScopeSummary(raw: unknown): Omit<ScopeSimulationInsight, "scope" | "source" | "staleAt"> | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.generatedAt !== "string") return null;
  if (!Array.isArray(r.highlights) || !Array.isArray(r.commonIssues)) return null;
  return {
    generatedAt: r.generatedAt,
    highlights: r.highlights as ScopeSimulationHighlight[],
    commonIssues: r.commonIssues as ScopeSimulationIssue[],
    notice: typeof r.notice === "string" ? r.notice : undefined,
  };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuidString(value: unknown): boolean {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function snapshotCriterionNames(snapshot: unknown): Map<string, string> {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return new Map();
  const criteria = (snapshot as { scoringCriteria?: unknown }).scoringCriteria;
  if (!Array.isArray(criteria)) return new Map();
  return new Map(criteria.filter((row) => row && typeof row.id === "string" && typeof row.name === "string").map((row) => [row.id, row.name]));
}

async function loadCriterionNameMap(instanceIds: string[]): Promise<Map<string, string>> {
  if (instanceIds.length === 0) return new Map();
  const taskInstances = await prisma.taskInstance.findMany({
    where: { id: { in: instanceIds } },
    select: { taskId: true, taskSnapshot: true },
  });
  const taskIds = Array.from(new Set(taskInstances.map((t) => t.taskId)));
  if (taskIds.length === 0) return new Map();
  const criteria = await prisma.scoringCriterion.findMany({
    where: { taskId: { in: taskIds } },
    select: { id: true, name: true },
  });
  return new Map([...criteria.map((c): [string,string] => [c.id, c.name]), ...taskInstances.flatMap((task) => [...snapshotCriterionNames(task.taskSnapshot)])]);
}

function resolveCriterionName(
  criterionId: string,
  fallbackName: string,
  nameMap: Map<string, string>,
): string {
  const mapped = nameMap.get(criterionId);
  if (mapped) return mapped;
  if (isUuidString(fallbackName)) {
    const remapped = nameMap.get(fallbackName);
    if (remapped) return remapped;
  }
  return fallbackName;
}

async function normalizeIssueCriterionNames(
  scope: ScopeKey,
  issues: ScopeSimulationIssue[],
): Promise<ScopeSimulationIssue[]> {
  const instances = await prisma.taskInstance.findMany({
    where: { ...buildInstanceWhere(scope), taskType: "simulation" },
    select: { id: true },
  });
  const instanceIds = instances.map((i) => i.id);
  const nameMap = await loadCriterionNameMap(instanceIds);
  if (nameMap.size === 0) return issues;
  return issues.map((issue) => ({
    ...issue,
    relatedCriterion: nameMap.get(issue.relatedCriterion) ?? issue.relatedCriterion,
    evidence: issue.evidence.map((ev) => ({
      ...ev,
      rubricCriterion: nameMap.get(ev.rubricCriterion) ?? ev.rubricCriterion,
    })),
  }));
}

const INTERVENTION_REASON_LABELS = {
  not_submitted: "未提交",
  low_score: "低掌握",
  declining: "退步",
} as const;

/** 没有数的写「无」，不让 AI 照抄 null */
function roundedOrNone(value: number | null): number | "无" {
  return value == null ? "无" : roundTo(value, 1);
}

function percentOrNone(rate: number | null): number | "无" {
  return rate == null ? "无" : Math.round(rate * 100);
}

const TEACHING_ADVICE_FALLBACK_NOTICE = "AI 教学建议暂时没有生成成功，下面是按规则给出的固定建议，不是 AI 写的。请稍后点「重新生成」重试。";

export async function getScopeTeachingAdvice(
  scope: ScopeKey,
  options?: { forceFresh?: boolean; teacherId?: string },
): Promise<ScopeTeachingAdvice> {
  const scopeHash = computeScopeHash(scope);
  const now = new Date();
  const cacheCutoff = new Date(now.getTime() - CACHE_TTL_MS);

  if (options?.forceFresh && options.teacherId) {
    assertAiFeatureCooldown(options.teacherId, `scopeTeachingAdvice:${scopeHash}`);
  }

  if (!options?.forceFresh) {
    const cached = await prisma.analysisReport.findFirst({
      where: { scopeHash, createdAt: { gt: cacheCutoff } },
      orderBy: { createdAt: "desc" },
      select: { scopeSummary: true, createdAt: true },
    });
    const cachedAdvice = parseCachedTeachingAdvice(cached?.scopeSummary);
    if (cachedAdvice) {
      return {
        ...cachedAdvice,
        scope,
        source: "cache",
        staleAt: new Date(cached!.createdAt.getTime() + CACHE_TTL_MS).toISOString(),
      };
    }
  }

  const fresh = await buildScopeTeachingAdviceFresh(scope, now, options?.teacherId);
  await persistTeachingAdvice(scopeHash, fresh, options?.teacherId);
  return {
    ...fresh,
    staleAt: new Date(now.getTime() + CACHE_TTL_MS).toISOString(),
  };
}

async function buildScopeTeachingAdviceFresh(
  scope: ScopeKey,
  now: Date,
  teacherId: string | undefined,
): Promise<ScopeTeachingAdvice> {
  const { getAnalyticsV2Diagnosis } = await import("./analytics-v2.service");
  const diagnosis = await getAnalyticsV2Diagnosis({
    courseId: scope.courseId,
    chapterId: scope.chapterId,
    sectionId: scope.sectionId,
    classIds: scope.classIds,
    taskType: scope.taskType,
    taskInstanceId: scope.taskInstanceId,
  });

  const simulation = await getScopeSimulationInsights(scope, { teacherId });

  const interventionsTop = [...diagnosis.studentInterventions]
    .sort((a, b) => {
      const reasonOrder = { not_submitted: 0, low_score: 1, declining: 2 } as const;
      const ra = reasonOrder[a.reason];
      const rb = reasonOrder[b.reason];
      if (ra !== rb) return ra - rb;
      const sa = a.selectedScore ?? Number.POSITIVE_INFINITY;
      const sb = b.selectedScore ?? Number.POSITIVE_INFINITY;
      return sa - sb;
    })
    .slice(0, 15);

  const riskChapters = diagnosis.chapterDiagnostics.filter(isRiskChapter);

  const fallback = buildFallbackAdvice(scope, now, diagnosis, riskChapters, interventionsTop);

  if (!teacherId) {
    return { ...fallback, notice: TEACHING_ADVICE_FALLBACK_NOTICE };
  }

  // 旧缓存的描述可能提到证据、亮点和干预名单以外的学生。即使提交已删除也要遮盖。
  const simulationStudents = await prisma.user.findMany({
    where: { submissions: { some: {
      taskType: "simulation", taskInstance: { ...buildInstanceWhere(scope), taskType: "simulation" },
    } } },
    select: { id: true, name: true },
  });
  const knownStudents = [
    ...diagnosis.studentInterventions,
    ...simulation.highlights,
    ...simulation.commonIssues.flatMap((issue) => issue.evidence ?? []),
  ];
  const roster = [...knownStudents.map((row) => ({ id: row.studentId, name: row.studentName })), ...simulationStudents];
  const session = createDeidSession(roster);

  // 发给 AI 的数据用中文名称：它要在建议里引用数据，原样给英文字段名，老师就会看到「studentInterventionsTop 显示…」
  const promptInput = {
    范围: {
      课程: diagnosis.scope.courseTitle,
      班级数: diagnosis.scope.classIds.length,
    },
    整体情况: {
      "完成率（%）": percentOrNone(diagnosis.kpis.completionRate),
      "平均得分率（%）": roundedOrNone(diagnosis.kpis.avgNormalizedScore),
      已过截止未公布份数: diagnosis.kpis.pendingReleaseCount,
      风险章节数: riskChapters.length,
      需关注学生数: new Set(diagnosis.studentInterventions.map((i) => i.studentId)).size,
      应交人数: diagnosis.kpis.assignedStudents,
      已交人数: diagnosis.kpis.submittedStudents,
      已批改人数: diagnosis.kpis.gradedStudents,
    },
    模拟对话共性问题: simulation.commonIssues.slice(0, 3).map((issue) => ({
      问题: session.sanitize(issue.title),
      说明: session.sanitize(issue.description),
      评分维度: session.sanitize(issue.relatedCriterion),
      涉及人数: issue.frequency,
    })),
    风险章节: riskChapters.slice(0, 5).map((chapter) => ({
      章节: session.sanitize(chapter.title),
      "完成率（%）": percentOrNone(chapter.completionRate),
      "平均得分率（%）": roundedOrNone(chapter.avgNormalizedScore),
      任务数: chapter.instanceCount,
    })),
    需关注的学生: interventionsTop.map((row) => ({
      学生: session.aliasOf(row.studentId),
      班级: row.className,
      原因: INTERVENTION_REASON_LABELS[row.reason],
      // 没交的没有分，不写「得分率无」
      ...(row.reason !== "not_submitted" && { "得分率（%）": roundedOrNone(row.selectedScore) }),
    })),
  };

  const adviceSchema = z.object({
    knowledgeGoals: z.array(z.object({ point: z.string(), evidence: z.string() })),
    skillGoals: z.array(z.object({ point: z.string(), evidence: z.string() })).default([]),
    pedagogyAdvice: z.array(z.object({ method: z.string(), evidence: z.string() })),
    focusGroups: z.array(
      z.object({
        group: z.string(),
        action: z.string(),
        studentAliases: z.array(z.string()).default([]),
        evidence: z.string(),
      }),
    ),
    nextSteps: z.array(z.object({ step: z.string(), evidence: z.string() })),
  });

  const promptInputJson = JSON.stringify(promptInput, null, 2);
  const builtAdvice = buildScopeInsightsAdvicePrompt({ promptInputJson });
  const systemPrompt = builtAdvice.systemPrompt;
  const userPrompt = builtAdvice.userPrompt;

  // 发出去过的代号（干预名单和共性问题里的）都认，正文换回姓名，关注群体列得出名字；AI 猜的不点名
  const sentIds = new Set(roster.map(({ id }) => id).filter((id) => promptInputJson.includes(session.aliasOf(id))));
  const restore = (text: string) => stripRefCodes(session.restore(text, sentIds));
  const restoreGoal = (goal: AdviceKnowledgeGoal) => ({
    point: restore(goal.point), evidence: restore(goal.evidence),
  });

  try {
    const ai = await aiGenerateJSON("insights", teacherId, systemPrompt, userPrompt, adviceSchema, 1, { promptVersion: SCOPE_INSIGHTS_ADVICE_PROMPT_VERSION, metadata: { tool: "teachingAdvice", courseId: scope.courseId } });
    return {
      scope,
      generatedAt: now.toISOString(),
      source: "fresh",
      knowledgeGoals: ai.knowledgeGoals.slice(0, 4).map(restoreGoal),
      skillGoals: (ai.skillGoals ?? []).slice(0, 3).map(restoreGoal),
      pedagogyAdvice: ai.pedagogyAdvice.slice(0, 4).map((row) => ({
        method: restore(row.method), evidence: restore(row.evidence),
      })),
      focusGroups: ai.focusGroups.slice(0, 3).map((group) => ({
        group: restore(group.group),
        action: restore(group.action),
        evidence: restore(group.evidence),
        studentIds: [...new Set(group.studentAliases
          .map((alias) => session.resolve(alias))
          .filter((id): id is string => id !== null && sentIds.has(id)))],
      })),
      nextSteps: ai.nextSteps.slice(0, 4).map((row) => ({
        step: restore(row.step), evidence: restore(row.evidence),
      })),
    };
  } catch (err) {
    console.error("[scope-insights] teaching advice LLM fallback:", err);
    return { ...fallback, notice: TEACHING_ADVICE_FALLBACK_NOTICE };
  }
}

function buildFallbackAdvice(
  scope: ScopeKey,
  now: Date,
  diagnosis: Awaited<ReturnType<typeof import("./analytics-v2.service").getAnalyticsV2Diagnosis>>,
  riskChapters: typeof diagnosis.chapterDiagnostics,
  interventionsTop: typeof diagnosis.studentInterventions,
): ScopeTeachingAdvice {
  const completionPct = diagnosis.kpis.completionRate !== null ? Math.round(diagnosis.kpis.completionRate * 100) : null;
  const avgScore = diagnosis.kpis.avgNormalizedScore;

  const knowledgeGoals: AdviceKnowledgeGoal[] = [];
  if (avgScore !== null && avgScore < LOW_SCORE_PERCENT) {
    knowledgeGoals.push({
      point: "强化基础知识点掌握",
      evidence: `当前归一化均分 ${avgScore.toFixed(1)}% 低于及格线，需巩固核心概念。`,
    });
  }
  for (const chapter of riskChapters.slice(0, 2)) {
    knowledgeGoals.push({
      point: `重点复盘「${chapter.title}」`,
      evidence: `该章节均分 ${chapter.avgNormalizedScore !== null ? chapter.avgNormalizedScore.toFixed(1) + "%" : "无"} / 完成率 ${chapter.completionRate !== null ? Math.round(chapter.completionRate * 100) + "%" : "无"}，存在掌握风险。`,
    });
  }
  if (knowledgeGoals.length === 0) {
    knowledgeGoals.push({
      point: "保持当前知识点节奏",
      evidence: `KPI 范围内未触发明显风险，可在下一节课开始小测稳住。`,
    });
  }

  const pedagogyAdvice: AdvicePedagogyAdvice[] = [
    {
      method: "针对低分维度安排 1 节翻转课堂",
      evidence: `共有 ${interventionsTop.filter((i) => i.reason === "low_score").length} 名学生归入「低掌握」，建议先小组讨论再统讲。`,
    },
    {
      method: "在课堂引入典型对话回放",
      evidence: `结合 simulation 高分学生回答片段做对照讲解，提升学生对评分维度的直觉。`,
    },
  ];

  const groupedByReason = new Map<string, typeof interventionsTop>();
  for (const row of interventionsTop) {
    const arr = groupedByReason.get(row.reason) ?? [];
    arr.push(row);
    groupedByReason.set(row.reason, arr);
  }
  const focusGroups: AdviceFocusGroup[] = Array.from(groupedByReason.entries())
    .map(([reason, rows]) => ({
      group: `${rows.length} 名${INTERVENTION_REASON_LABELS[reason as keyof typeof INTERVENTION_REASON_LABELS] ?? reason}学生`,
      action:
        reason === "not_submitted"
          ? "课前点名 + 设定明确补交截止"
          : reason === "low_score"
            ? "课中安排 5 分钟 1v1 复盘 + 同类小练习"
            : "课后单独沟通学习节奏，必要时调整任务难度",
      studentIds: Array.from(new Set(rows.map((r) => r.studentId))),
      evidence: `${rows.slice(0, 3).map((r) => r.studentName).join("、")}${rows.length > 3 ? "等" : ""}`,
    }))
    .filter((group) => group.studentIds.length > 0)
    .slice(0, 3);

  const nextSteps: AdviceNextStep[] = [
    {
      step: completionPct !== null && completionPct < 60
        ? "先把未完成名单点齐再推进新内容"
        : "维持当前节奏，下一次课收一组小测",
      evidence: `当前完成率 ${completionPct !== null ? completionPct + "%" : "无"}。`,
    },
    {
      step: "发一条课程公告，统一回答大家共同的问题",
      evidence: "可减少课后重复答疑，并形成知识沉淀。",
    },
  ];
  if (diagnosis.kpis.pendingReleaseCount > 0) {
    nextSteps.push({
      step: `尽快批改并发布 ${diagnosis.kpis.pendingReleaseCount} 件待发布作业`,
      evidence: `截止日已过未发布数 = ${diagnosis.kpis.pendingReleaseCount}，会延迟学生反馈。`,
    });
  }

  return {
    scope,
    generatedAt: now.toISOString(),
    source: "fallback",
    knowledgeGoals,
    skillGoals: [],
    pedagogyAdvice,
    focusGroups,
    nextSteps,
    notice: TEACHING_ADVICE_FALLBACK_NOTICE,
  };
}

async function persistTeachingAdvice(
  scopeHash: string,
  advice: ScopeTeachingAdvice,
  teacherId: string | undefined,
): Promise<void> {
  const cached = await prisma.analysisReport.findFirst({
    where: { scopeHash },
    orderBy: { createdAt: "desc" },
    select: { id: true, scopeSummary: true },
  });
  const teachingPayload = serializeTeachingAdvice(advice);
  if (cached) {
    const existing =
      cached.scopeSummary && typeof cached.scopeSummary === "object" && !Array.isArray(cached.scopeSummary)
        ? (cached.scopeSummary as Record<string, unknown>)
        : {};
    await prisma.analysisReport.update({
      where: { id: cached.id },
      data: {
        scopeSummary: { ...existing, teachingAdvice: teachingPayload } as unknown as Prisma.InputJsonValue,
      },
    });
  } else {
    await prisma.analysisReport.create({
      data: {
        scopeHash,
        scopeSummary: { teachingAdvice: teachingPayload } as unknown as Prisma.InputJsonValue,
        createdBy: teacherId ?? "system",
        studentCount: 0,
        report: { kind: "scope_teaching_advice" } as Prisma.InputJsonValue,
      },
    });
  }
}

function serializeTeachingAdvice(advice: ScopeTeachingAdvice) {
  return {
    generatedAt: advice.generatedAt,
    source: advice.source,
    knowledgeGoals: advice.knowledgeGoals,
    skillGoals: advice.skillGoals,
    pedagogyAdvice: advice.pedagogyAdvice,
    focusGroups: advice.focusGroups,
    nextSteps: advice.nextSteps,
    notice: advice.notice ?? null,
  };
}

function parseCachedTeachingAdvice(
  raw: unknown,
): Omit<ScopeTeachingAdvice, "scope" | "source" | "staleAt"> | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const advice = r.teachingAdvice;
  if (!advice || typeof advice !== "object") return null;
  const a = advice as Record<string, unknown>;
  if (typeof a.generatedAt !== "string") return null;
  if (
    !Array.isArray(a.knowledgeGoals) ||
    !Array.isArray(a.pedagogyAdvice) ||
    !Array.isArray(a.focusGroups) ||
    !Array.isArray(a.nextSteps)
  ) {
    return null;
  }
  return {
    generatedAt: a.generatedAt,
    knowledgeGoals: a.knowledgeGoals as AdviceKnowledgeGoal[],
    skillGoals: Array.isArray(a.skillGoals) ? (a.skillGoals as AdviceKnowledgeGoal[]) : [],
    pedagogyAdvice: a.pedagogyAdvice as AdvicePedagogyAdvice[],
    focusGroups: a.focusGroups as AdviceFocusGroup[],
    nextSteps: a.nextSteps as AdviceNextStep[],
    notice: typeof a.notice === "string" ? a.notice : undefined,
  };
}

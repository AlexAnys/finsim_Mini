import { createDeidSession, refCode, stripRefCodes } from "@/lib/ai/deidentify";
import { getCurrentWeekNumber, isSlotActiveForWeek } from "@/lib/utils/schedule-dates";
import { beijingDate } from "@/lib/utils/beijing-date";
import { courseClassLabel } from "@/lib/utils/teacher-courses-transforms";
import { prisma } from "@/lib/db/prisma";
import { z } from "zod";
import { aiGenerateJSON } from "./ai.service";
import { assertAiFeatureCooldown } from "./ai-throttle.service";
import { weeklyStatistics } from "./insight-statistics";
import { captureAiRuns, summarizeAiRuns } from "./ai-run-context";
import { teacherCourseFilter } from "@/lib/services/course.service";
import {
  buildWeeklyInsightPrompt as buildWeeklyInsightPromptRegistry,
  WEEKLY_INSIGHT_PROMPT_VERSION,
} from "@/lib/ai/prompts/weekly-insight";

/**
 * Weekly insight aggregation service (PR-DASH-1e · B3).
 *
 * 拉过去 7 天该教师 courses 下所有 graded + released submissions（含 evaluation/conceptTags/score），
 * 关联的 task instances + tasks + chapters + sections，
 * 以及接下来 7 天有哪些课。
 * 模型只生成文字建议，成绩统计由程序计算：
 *  - weakConceptsByCourse — 各课弱点概念聚合
 *  - classDifferences — 班级差异
 *  - studentClusters — 学生聚类
 *  - upcomingClassRecommendations — 接下来 N 节课的教学建议
 *  - highlightSummary — 本周教学需关注摘要
 *
 * Cache 15min（in-memory Map by teacherId + 时间戳）。?force=true 跳缓存重新生成。
 */

// ============================================
// 输出类型
// ============================================

export interface WeakConceptsByCourse {
  courseId: string;
  courseTitle: string;
  concepts: Array<{
    tag: string;
    errorRate: number; // 0-1
    exampleStudents: string[];
  }>;
}

export interface ClassDifference {
  classId: string;
  className: string;
  avgScore: number | null;
  summary: string;
}

export interface StudentCluster {
  label: string;
  size: number;
  characteristics: string;
}

export interface UpcomingClassRecommendation {
  scheduleSlotId: string;
  courseTitle: string;
  date: string; // ISO yyyy-mm-dd
  recommendation: string;
}

export interface WeeklyInsightPayload {
  weakConceptsByCourse: WeakConceptsByCourse[];
  classDifferences: ClassDifference[];
  studentClusters: StudentCluster[];
  upcomingClassRecommendations: UpcomingClassRecommendation[];
  highlightSummary: string;
  /** Only genuinely empty data should ask the teacher to publish results. */
  emptyState?: boolean;
  aiUnavailable?: boolean;
}

export interface WeeklyInsightResult {
  payload: WeeklyInsightPayload;
  generatedAt: Date;
  /** 用作前端展示数据范围 */
  windowStart: Date;
  windowEnd: Date;
  /** 本次聚合涉及的 graded 提交数 */
  submissionCount: number;
  sampledSubmissionCount?: number;
  /** cache 命中标记，便于前端展示"已缓存"状态 */
  cached: boolean;
  /** 模型标识 "provider:model"，AI 失败或老条目可为 null */
  modelUsed: string | null;
  /** AI 调用耗时（毫秒），便于 modal 显示 "耗时 N.Ns" */
  durationMs: number | null;
  /** AI 输入 token 数（来自 Vercel SDK usage），老条目或失败可为 null */
  inputTokens: number | null;
  /** AI 输出 token 数 */
  outputTokens: number | null;
  /** 本次 AI 调用估算成本（USD），不在 cost 表中的模型为 null */
  costEstUSD: number | null;
}

// ============================================
// Cache
// ============================================

interface CacheEntry {
  result: WeeklyInsightResult;
  expiresAt: number;
}

const CACHE_TTL_MS = 15 * 60 * 1000; // Short-lived: newly released or corrected grades should appear soon.
const cache = new Map<string, CacheEntry>();

/** Test-only helper: 清空缓存以便单测之间隔离。 */
export function __clearWeeklyInsightCache() {
  cache.clear();
}

// ============================================
// AI Schema
// ============================================

/** 只收 AI 真正写的两块；薄弱概念、班级差异、学生分群用程序算的（weeklyStatistics）。 */
const aiSchema = z.object({
  upcomingClassRecommendations: z
    .array(
      z.object({
        scheduleSlotId: z.string(),
        courseTitle: z.string(),
        date: z.string(),
        recommendation: z.string(),
      }),
    )
    .default([]),
  highlightSummary: z.string().default(""),
});

// ============================================
// Prompt 构建（纯函数，方便单测）
// ============================================

export interface PromptInput {
  windowStart: Date;
  windowEnd: Date;
  submissions: Array<{
    submissionId: string;
    studentId: string;
    studentName: string;
    classId: string | null;
    className: string | null;
    courseId: string | null;
    courseTitle: string | null;
    chapterTitle: string | null;
    sectionTitle: string | null;
    taskName: string;
    taskType: string;
    score: number | null;
    maxScore: number | null;
    feedback: string;
    conceptTags: string[];
  }>;
  upcomingSlots: Array<{
    scheduleSlotId: string;
    courseId: string;
    courseTitle: string;
    date: string;
    weekday: string;
    time: string;
    classroom: string | null;
    className: string | null;
  }>;
}

function prepareWeeklyInsight(input: PromptInput) {
  const session = createDeidSession(input.submissions.map((s) => ({ id: s.studentId, name: s.studentName })));
  const statistics = weeklyStatistics(input.submissions);
  const prompt = buildWeeklyInsightPromptRegistry({
    ...input,
    submissions: input.submissions.map((row, index) => ({
      classId: row.classId,
      className: row.className,
      courseId: row.courseId,
      courseTitle: row.courseTitle,
      taskType: row.taskType,
      score: row.score,
      maxScore: row.maxScore,
      submissionAlias: refCode("SUB", index, input.submissions.length),
      studentAlias: session.aliasOf(row.studentId),
      taskName: session.sanitize(row.taskName),
      chapterTitle: row.chapterTitle && session.sanitize(row.chapterTitle),
      sectionTitle: row.sectionTitle && session.sanitize(row.sectionTitle),
      feedback: session.sanitize(row.feedback, row.studentId),
      conceptTags: row.conceptTags.map((tag) => session.sanitize(tag, row.studentId)),
    })),
    statistics: {
      ...statistics,
      weakConceptsByCourse: statistics.weakConceptsByCourse.map((course) => ({
        ...course,
        concepts: course.concepts.map(({ tag, errorRate }) => ({ tag: session.sanitize(tag), errorRate })),
      })),
    },
  });
  return { prompt, statistics, session };
}

export function buildWeeklyInsightPrompt(input: PromptInput) {
  const { systemPrompt, userPrompt } = prepareWeeklyInsight(input).prompt;
  return { systemPrompt, userPrompt };
}

// ============================================
// 主入口
// ============================================

export interface GenerateOptions {
  /** 跳过缓存重新生成 */
  force?: boolean;
  /** 测试用：注入"现在"时间 */
  now?: Date;
}

// Unit 15: 空数据时缩短 cache（5 分钟）— 避免老师 release 完仍卡在 emptyState 7 天
const EMPTY_STATE_CACHE_TTL_MS = 5 * 60_000;

/**
 * Unit 15: 把 AI catch 到的 err 按关键字分级，输出中文 highlightSummary 文案。
 *
 * - 超时（Vercel AI SDK 30s timeout / abort）
 * - 配额耗尽（429 / rate limit / quota）
 * - 模型未配置（AI_PROVIDER_NOT_CONFIGURED 或类似）
 * - 其他（截前 100 字 err.message 帮助 troubleshoot）
 */
export function classifyAiErrorSummary(err: unknown): string {
  const msg =
    err instanceof Error
      ? `${err.name}: ${err.message}`
      : typeof err === "string"
        ? err
        : "未知错误";
  const lower = msg.toLowerCase();

  if (
    lower.includes("timeout") ||
    lower.includes("aborted") ||
    lower.includes("aborterror")
  ) {
    return "AI 生成超时（30s+），请检查网络或稍后重试。";
  }
  if (
    lower.includes("rate limit") ||
    lower.includes("ratelimit") ||
    lower.includes("rate_limit") ||
    lower.includes("quota") ||
    lower.includes("429")
  ) {
    return "AI 服务繁忙（配额已用尽），请联系管理员。";
  }
  if (
    lower.includes("not_configured") ||
    lower.includes("not configured") ||
    lower.includes("ai_provider")
  ) {
    return "AI 模型未配置，请联系管理员。";
  }
  // 默认通用：含 err.message 前 100 字
  const tail = msg.length > 100 ? `${msg.slice(0, 100)}...` : msg;
  return `AI 服务暂不可用：${tail}。请稍后重试。`;
}

export async function generateWeeklyInsight(
  teacherId: string,
  options: GenerateOptions = {},
): Promise<WeeklyInsightResult> {
  const now = options.now ?? new Date();

  if (options.force) {
    assertAiFeatureCooldown(teacherId, "weeklyInsight");
  }

  if (!options.force) {
    const cached = cache.get(teacherId);
    if (cached && cached.expiresAt > now.getTime()) {
      return { ...cached.result, cached: true };
    }
  }

  const windowStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const windowEnd = now;
  const upcomingEnd = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

  // 1) 拉过去 7 天 graded + released submissions（限定教师拥有/协作的课程）
  const allSubmissions = await prisma.submission.findMany({
    where: {
      status: "graded",
      deletedAt: null,
      releasedAt: { not: null },
      gradedAt: { gte: windowStart, lte: windowEnd },
      OR: [
        { taskInstance: { createdBy: teacherId } },
        { taskInstanceId: null, task: { creatorId: teacherId } },
        { taskInstance: { course: teacherCourseFilter(teacherId) } },
      ],
    },
    include: {
      student: { select: { id: true, name: true } },
      task: { select: { id: true, taskName: true, taskType: true } },
      taskInstance: {
        include: {
          class: { select: { id: true, name: true } },
          course: { select: { id: true, courseTitle: true } },
          chapter: { select: { id: true, title: true } },
          section: { select: { id: true, title: true } },
        },
      },
      simulationSubmission: true,
      quizSubmission: true,
      subjectiveSubmission: true,
    },
    orderBy: [{ submittedAt: "desc" }, { id: "desc" }],
  });

  const seenAttempts = new Set<string>();
  const submissions = allSubmissions.filter((submission) => {
    const key = `${submission.studentId}:${submission.taskInstanceId || submission.taskId}`;
    if (seenAttempts.has(key)) return false;
    seenAttempts.add(key);
    return true;
  });

  // 2) 拉教师课表，再按星期/节次/教学周范围算未来 7 天实际发生的课。
  const slots = await prisma.scheduleSlot.findMany({
    where: { course: teacherCourseFilter(teacherId) },
    include: {
      course: {
        select: {
          id: true,
          courseTitle: true,
          classId: true,
          semesterStartDate: true,
          class: { select: { id: true, name: true } },
          classes: { select: { class: { select: { id: true, name: true } } } },
        },
      },
    },
    orderBy: [{ dayOfWeek: "asc" }, { slotIndex: "asc" }],
  });

  // 3) 用 transforms 已有逻辑（在 service 内 inline 简版）算未来 7 天发生的真实日期
  const upcomingSlots = computeUpcomingOccurrences(slots, now, upcomingEnd);

  // 4) 整理 PromptInput
  const promptInput: PromptInput = {
    windowStart,
    windowEnd,
    submissions: submissions.map((s) => {
      let conceptTags: string[] = [];
      let feedback = "";
      if (s.simulationSubmission) {
        conceptTags = s.simulationSubmission.conceptTags ?? [];
        const ev = s.simulationSubmission.evaluation as { feedback?: string } | null;
        feedback = ev?.feedback ?? "";
      } else if (s.quizSubmission) {
        conceptTags = s.quizSubmission.conceptTags ?? [];
        const ev = s.quizSubmission.evaluation as { feedback?: string } | null;
        feedback = ev?.feedback ?? "";
      } else if (s.subjectiveSubmission) {
        conceptTags = s.subjectiveSubmission.conceptTags ?? [];
        const ev = s.subjectiveSubmission.evaluation as { feedback?: string } | null;
        feedback = ev?.feedback ?? "";
      }
      return {
        submissionId: s.id,
        studentId: s.student.id,
        studentName: s.student.name,
        classId: s.taskInstance?.class?.id ?? null,
        className: s.taskInstance?.class?.name ?? null,
        courseId: s.taskInstance?.course?.id ?? null,
        courseTitle: s.taskInstance?.course?.courseTitle ?? null,
        chapterTitle: s.taskInstance?.chapter?.title ?? null,
        sectionTitle: s.taskInstance?.section?.title ?? null,
        taskName: s.task.taskName,
        taskType: s.task.taskType,
        score: s.score !== null ? Number(s.score) : null,
        maxScore: s.maxScore !== null ? Number(s.maxScore) : null,
        feedback,
        conceptTags,
      };
    }),
    upcomingSlots,
  };

  // Unit 15 · short-circuit: 0 submissions 直接返回 emptyState，不调 AI
  if (promptInput.submissions.length === 0) {
    const emptyResult: WeeklyInsightResult = {
      payload: {
        weakConceptsByCourse: [],
        classDifferences: [],
        studentClusters: [],
        upcomingClassRecommendations: [],
        highlightSummary: "本周尚无已批改且已公布的提交，暂无可聚合的洞察。",
        emptyState: true,
      },
      generatedAt: now,
      windowStart,
      windowEnd,
      submissionCount: 0,
      cached: false,
      modelUsed: null,
      durationMs: 0,
      inputTokens: null,
      outputTokens: null,
      costEstUSD: null,
    };
    cache.set(teacherId, {
      result: emptyResult,
      expiresAt: now.getTime() + EMPTY_STATE_CACHE_TTL_MS,
    });
    return emptyResult;
  }

  // 5) 调 AI（包计时 + 读 provider/model 写入 meta，供 modal footer 展示）
  const { prompt: { systemPrompt, userPrompt }, statistics, session } = prepareWeeklyInsight(promptInput);
  const restore = (text: string) => stripRefCodes(session.restore(text));

  let payload: WeeklyInsightPayload;
  let aiSucceeded = true;
  let modelUsed: string | null = null;
  let durationMs: number | null = null;
  let inputTokens: number | null = null;
  let outputTokens: number | null = null;
  let costEstUSD: number | null = null;
  const aiStartedAt = Date.now();
  try {
    let effectiveModel: string | null = null;
    const captured = await captureAiRuns({ weeklyInsightTeacherId: teacherId, windowStart: windowStart.toISOString(), windowEnd: windowEnd.toISOString() }, () => aiGenerateJSON(
      "weeklyInsight",
      teacherId,
      systemPrompt,
      userPrompt,
      aiSchema,
      2,
      { promptVersion: WEEKLY_INSIGHT_PROMPT_VERSION, onResolved: (resolved) => { effectiveModel = `${resolved.provider}:${resolved.model}`; } },
    ));
    const ai = captured.result;
    modelUsed = effectiveModel;
    durationMs = Date.now() - aiStartedAt;
    const usage = summarizeAiRuns(captured.runs);
    inputTokens = usage?.inputTokens ?? null;
    outputTokens = usage?.outputTokens ?? null;
    costEstUSD = usage?.costEstUSD ?? null;
    payload = {
      ...statistics,
      upcomingClassRecommendations: ai.upcomingClassRecommendations.filter((recommendation) =>
        promptInput.upcomingSlots.some((slot) => slot.scheduleSlotId === recommendation.scheduleSlotId && slot.date === recommendation.date)
      ).map((recommendation) => ({
        ...recommendation,
        courseTitle: promptInput.upcomingSlots.find((slot) => slot.scheduleSlotId === recommendation.scheduleSlotId)!.courseTitle,
        recommendation: restore(recommendation.recommendation).slice(0, 120),
      })),
      highlightSummary: restore(ai.highlightSummary).slice(0, 200),
    };
  } catch (err) {
    aiSucceeded = false;
    durationMs = Date.now() - aiStartedAt;
    console.error("[weekly-insight] AI 聚合失败，保留程序统计：", err);
    payload = {
      ...statistics,
      upcomingClassRecommendations: [],
      highlightSummary: classifyAiErrorSummary(err),
      aiUnavailable: true,
    };
  }

  const result: WeeklyInsightResult = {
    payload,
    generatedAt: now,
    windowStart,
    windowEnd,
    submissionCount: promptInput.submissions.length,
    sampledSubmissionCount: Math.min(80, promptInput.submissions.length),
    cached: false,
    modelUsed,
    durationMs,
    inputTokens,
    outputTokens,
    costEstUSD,
  };

  // 成功结果缓存 15 分钟；AI 失败只缓存 5 分钟，force 始终可重新生成。
  const noData = aiSucceeded === false && promptInput.submissions.length === 0;
  if (aiSucceeded || noData) {
    cache.set(teacherId, {
      result,
      expiresAt: now.getTime() + CACHE_TTL_MS,
    });
  } else {
    cache.set(teacherId, {
      result,
      expiresAt: now.getTime() + 5 * 60 * 1000,
    });
  }

  return result;
}

// ============================================
// 课表 → 未来 7 天的上课时间
// ============================================

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

interface SlotRow {
  id: string;
  courseId: string;
  dayOfWeek: number;
  slotIndex: number;
  startWeek: number;
  endWeek: number;
  timeLabel: string;
  classroom: string | null;
  weekType: string;
  course: {
    id: string;
    courseTitle: string;
    classId: string | null;
    semesterStartDate: Date | null;
    class: { id: string; name: string } | null;
    classes?: Array<{ class: { id: string; name: string } }>;
  };
}

export function computeUpcomingOccurrences(
  slots: SlotRow[],
  now: Date,
  windowEnd: Date,
): PromptInput["upcomingSlots"] {
  const out: PromptInput["upcomingSlots"] = [];
  // 对每个 slot 在未来 7 天内逐日扫描，命中 dayOfWeek 且那天在起止周、单双周内才算。
  // 服务器是 UTC：星期几和日期按北京时间算，周一凌晨生成时才不会错一天。
  for (let dayOffset = 0; dayOffset <= 7; dayOffset++) {
    const candidate = new Date(now.getTime() + dayOffset * 24 * 60 * 60 * 1000);
    if (candidate > windowEnd) break;
    const beijing = new Date(candidate.getTime() + 8 * 60 * 60 * 1000);
    const candidateDow = beijing.getUTCDay();
    const day = new Date(beijing.getUTCFullYear(), beijing.getUTCMonth(), beijing.getUTCDate());
    for (const slot of slots) {
      if (slot.dayOfWeek !== (candidateDow || 7)) continue; // 课表里周日记的是 7
      const start = slot.course.semesterStartDate;
      const weekType = slot.weekType === "odd" || slot.weekType === "even" ? slot.weekType : "all";
      if (start && !isSlotActiveForWeek(getCurrentWeekNumber(start, day), slot.startWeek, slot.endWeek, weekType)) continue;
      out.push({
        scheduleSlotId: slot.id,
        courseId: slot.courseId,
        courseTitle: slot.course.courseTitle,
        date: beijingDate(candidate),
        weekday: WEEKDAY_LABELS[candidateDow],
        time: slot.timeLabel,
        classroom: slot.classroom,
        className: courseClassLabel(slot.course),
      });
    }
  }
  // 限制总条目（避免重复、过载）：取前 12 条
  return out.slice(0, 12);
}

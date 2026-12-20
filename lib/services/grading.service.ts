import { withAiDeadline } from "./ai-deadline-context";
import { captureAiRuns, summarizeAiRuns } from "./ai-run-context";
import { resolveGradingTask } from "./task-version";
import { createRubricEvaluationSchema } from "./ai-grade-validation";
import { readStoredFile } from "./storage.service";
import { extractDocumentText } from "./document-ingestion.service";
import { prisma } from "@/lib/db/prisma";
import { z } from "zod";
import * as aiService from "./ai.service";
import { updateSubmissionGrade } from "./submission.service";
import { isFeaturePaused } from "./feature-flag.service";
import { readPlan, TEACHING_FEATURE } from "@/lib/learning/plan";
import { logAuditEvent } from "./audit.service";
import {
  buildQuizShortAnswerGradePrompt,
  QUIZ_SHORT_ANSWER_GRADE_PROMPT_VERSION,
} from "@/lib/ai/prompts/quiz-short-answer-grade";
import {
  buildQuizConceptTagsPrompt,
  QUIZ_CONCEPT_TAGS_PROMPT_VERSION,
} from "@/lib/ai/prompts/quiz-concept-tags";
import {
  buildSubjectiveGradePrompt,
  SUBJECTIVE_GRADE_PROMPT_VERSION,
} from "@/lib/ai/prompts/subjective-grade";

// ============================================
// 统一批改入口
// ============================================

export const LATE_SUBMISSION_PENALTY_RATE = 0.2;

export interface LatePenaltyResult {
  applied: boolean;
  score: number;
  originalScore: number;
  penaltyAmount: number;
  rate: number;
}

export function computeLatePenalty(input: {
  score: number;
  maxScore: number;
  dueAt?: Date | string | null;
  submittedAt?: Date | string | null;
}): LatePenaltyResult {
  const originalScore = clampScore(input.score, input.maxScore);
  const dueAt = input.dueAt ? new Date(input.dueAt).getTime() : null;
  const submittedAt = input.submittedAt ? new Date(input.submittedAt).getTime() : null;
  const shouldApply =
    dueAt != null &&
    submittedAt != null &&
    Number.isFinite(dueAt) &&
    Number.isFinite(submittedAt) &&
    submittedAt > dueAt &&
    originalScore > 0;

  if (!shouldApply) {
    return {
      applied: false,
      score: originalScore,
      originalScore,
      penaltyAmount: 0,
      rate: LATE_SUBMISSION_PENALTY_RATE,
    };
  }

  const penaltyAmount = roundScore(originalScore * LATE_SUBMISSION_PENALTY_RATE);
  return {
    applied: true,
    score: clampScore(roundScore(originalScore - penaltyAmount), input.maxScore),
    originalScore,
    penaltyAmount,
    rate: LATE_SUBMISSION_PENALTY_RATE,
  };
}

function clampScore(score: number, maxScore: number) {
  if (!Number.isFinite(score)) return 0;
  const upper = Number.isFinite(maxScore) && maxScore > 0 ? maxScore : score;
  return Math.min(Math.max(roundScore(score), 0), upper);
}

function roundScore(score: number) {
  return Math.round(score * 100) / 100;
}

function latePenaltyMetadata(penalty: LatePenaltyResult) {
  return {
    applied: penalty.applied,
    rate: penalty.rate,
    originalScore: penalty.originalScore,
    penaltyAmount: penalty.penaltyAmount,
    adjustedScore: penalty.score,
    label: "迟交扣分 20%",
  };
}

function appendLatePenaltyFeedback(
  feedback: string | null | undefined,
  penalty: LatePenaltyResult,
) {
  if (!penalty.applied) return feedback || "";
  const prefix = feedback ? `${feedback}\n` : "";
  return `${prefix}已应用迟交扣分 20%，原始得分 ${penalty.originalScore}，扣除 ${penalty.penaltyAmount} 分，最终得分 ${penalty.score}。`;
}

// Fix 6: 批改失败时给学生的中文兜底文案（写进 evaluation.feedback）。
//
// 三类任务的失败都进入可恢复状态，不发布错误零分。
// 失败模式分两类：
//   - JSON parse / schema 失败 → "AI 模型输出格式异常"（提示老师）
//   - 其它（网络 / 超时 / provider 报错）→ "AI 批改服务暂未完成"（提示重试 / 联系老师）
// 评估对象保留 totalScore=0 + 空 rubric，避免前端 evaluation 渲染异常。
const FAILED_FEEDBACK_MESSAGE = "AI 批改暂未完成，请联系老师手动批改。";
const FAILED_FEEDBACK_JSON = "AI 批改暂未完成（模型输出格式异常），请联系老师手动批改。";

function isJsonShapeFailure(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err instanceof SyntaxError) return true;
  if (err.name === "ZodError") return true;
  const msg = err.message.toLowerCase();
  return /unexpected (?:end|token)|json|zod|ai_generate_failed/.test(msg);
}

async function writeGradingFailureFeedback(
  submission: SubmissionFull,
  err: unknown,
) {
  // Every task type must enter a recoverable failure state, including quiz.

  const feedback = isJsonShapeFailure(err)
    ? FAILED_FEEDBACK_JSON
    : FAILED_FEEDBACK_MESSAGE;
  const rubric =
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (submission.task?.scoringCriteria || []).map((c: any) => ({
      criterionId: c.id,
      score: 0,
      maxScore: c.maxPoints,
      comment: "批改失败",
    }));
  const maxScore = (submission.task?.scoringCriteria || []).reduce(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (sum: number, c: any) => sum + c.maxPoints,
    0,
  );

  try {
    await updateSubmissionGrade(submission.id, {
      status: "failed",
      score: 0,
      maxScore,
      evaluation: {
        totalScore: 0,
        maxScore,
        feedback,
        rubricBreakdown: rubric,
        failureReason: err instanceof Error ? err.message : String(err),
      },
    });
  } catch (writeErr) {
    console.error("[grading] 写入失败反馈失败（不阻塞）：", writeErr);
  }
}

/**
 * PR-SIM-1a D1: AI 批改完成时计算 releasedAt
 *
 * 行为：
 * - releaseMode === "auto" + autoReleaseAt 已到期（<= NOW）→ releasedAt = NOW（立即公布）
 * - releaseMode === "auto" + autoReleaseAt 未到 → releasedAt = null（等 cron 自动公布）
 * - releaseMode === "auto" + autoReleaseAt 为 null → releasedAt = NOW（auto 但教师没设时点 = 立即公布）
 * - releaseMode === "manual" → releasedAt = null（教师手动公布）
 * - 没有 taskInstance（独立任务）→ releasedAt = null（manual 默认行为）
 */
export function computeReleasedAtForGrading(args: {
  releaseMode: "auto" | "manual" | null | undefined;
  autoReleaseAt: Date | null | undefined;
  now?: Date;
}): Date | null {
  const now = args.now ?? new Date();
  if (args.releaseMode !== "auto") return null;
  if (!args.autoReleaseAt) return now;
  return args.autoReleaseAt.getTime() <= now.getTime() ? now : null;
}

/**
 * finalAttempt=false：后台还会自动重批（async-job 最多 3 次），这次出错不把提交标成失败、
 * 保持「批改中」；只有最后一次仍失败才标失败交给老师（负责人 2026-12-18 卡片「自动重批并放宽核对」）。
 */
export function gradeSubmission(submissionId: string, options: { finalAttempt?: boolean } = {}) {
  const finalAttempt = options.finalAttempt ?? true;
  return withAiDeadline(90_000, () => performGrading(submissionId, finalAttempt));
}

async function performGrading(submissionId: string, finalAttempt: boolean) {
  const submission = await prisma.submission.findUnique({
    where: { id: submissionId },
    include: {
      task: {
        include: {
          simulationConfig: true,
          quizConfig: true,
          subjectiveConfig: true,
          scoringCriteria: { orderBy: { order: "asc" } },
          quizQuestions: { orderBy: { order: "asc" } },
        },
      },
      simulationSubmission: true,
      quizSubmission: true,
      subjectiveSubmission: { include: { attachments: true } },
      taskInstance: {
        select: { id: true, releaseMode: true, autoReleaseAt: true, dueAt: true, createdBy: true, taskSnapshot: true },
      },
    },
  });

  if (!submission) throw new Error("SUBMISSION_NOT_FOUND");
  if (submission.deletedAt || submission.status === "graded") return;
  submission.task = resolveGradingTask(submission.taskSnapshot ?? submission.taskInstance?.taskSnapshot, submission.task);

  // PR-SIM-1a D1: 提前算好 releasedAt（每个 grade* 函数会传给 updateSubmissionGrade）
  const releasedAt = computeReleasedAtForGrading({
    releaseMode: submission.taskInstance?.releaseMode ?? null,
    autoReleaseAt: submission.taskInstance?.autoReleaseAt ?? null,
  });

  // 更新状态为批改中
  await updateSubmissionGrade(submissionId, { status: "grading" });

  // Each grading operation owns its AI receipts; concurrent submissions cannot borrow another run.
  const gradingStartedAt = new Date();
  const aiFeatureForTaskType: Record<string, "evaluation" | "quizGrade" | "subjectiveGrade"> = {
    simulation: "evaluation",
    quiz: "quizGrade",
    subjective: "subjectiveGrade",
  };

  try {
    let gradingDetail: Record<string, unknown> | undefined;
    const captured = await captureAiRuns({ submissionId }, async () => {
      switch (submission.taskType) {
        case "simulation":
          gradingDetail = await gradeSimulation(submission, releasedAt);
          break;
        case "quiz":
          await gradeQuiz(submission, releasedAt);
          break;
        case "subjective":
          await gradeSubjective(submission, releasedAt);
          break;
      }
    });

    // PR-1 D: ai_grading.complete audit (含 model + tokens) — 区别于教师手批 submission.grade
    const aiMeta = summarizeAiRuns(captured.runs);
    await logAuditEvent({
      action: "ai_grading.complete",
      actorRole: "system",
      actorId: submission.studentId,
      targetId: submissionId,
      targetType: "Submission",
      metadata: {
        taskType: submission.taskType,
        status: "graded",
        feature: aiFeatureForTaskType[submission.taskType],
        durationMs: Date.now() - gradingStartedAt.getTime(),
        ...gradingDetail,
        ...(aiMeta && {
          model: aiMeta.model,
          provider: aiMeta.provider,
          inputTokens: aiMeta.inputTokens,
          outputTokens: aiMeta.outputTokens,
          aiRunId: aiMeta.runId,
          aiRunIds: aiMeta.runIds,
        }),
      },
    });
  } catch (error) {
    console.error(finalAttempt ? "批改失败:" : "批改失败，稍后自动重批:", error);
    // Fix 6: 最后一次失败才写失败状态和给老师看的失败原因；还会自动重批时保持「批改中」。
    if (finalAttempt) await writeGradingFailureFeedback(submission, error);

    await logAuditEvent({
      action: "ai_grading.failed",
      actorRole: "system",
      actorId: submission.studentId,
      targetId: submissionId,
      targetType: "Submission",
      metadata: {
        taskType: submission.taskType,
        durationMs: Date.now() - gradingStartedAt.getTime(),
        error: error instanceof Error ? error.message : "unknown",
        willRetry: !finalAttempt,
      },
    });
    throw error;
  }
}

// ============================================
// 模拟对话批改
// ============================================

const AI_REVIEW_PREFIX = "AI 评分需老师复核：";

async function gradeSimulation(submission: SubmissionFull, releasedAt: Date | null) {
  if (!submission.simulationSubmission || !submission.task.simulationConfig) {
    throw new Error("MISSING_SIMULATION_DATA");
  }

  const config = submission.task.simulationConfig;
  const transcript = (submission.simulationSubmission.transcript as Array<{ role: string; text: string }>) || [];
  const assets = submission.simulationSubmission.assets as Record<string, unknown> | null;

  const settingsUserId = getSubmissionSettingsUserId(submission);
  // 打开了新教学模式（且开关没被暂停）的任务按编号证据逐点评分；其他任务照旧
  const plan = readPlan((config as { teachingPlan?: unknown }).teachingPlan);
  const teaching = plan && !(await isFeaturePaused(TEACHING_FEATURE)) ? { plan } : undefined;
  const evaluation = await aiService.evaluateSimulation(submission.studentId, {
    taskName: submission.task.taskName,
    requirements: submission.task.requirements || undefined,
    teaching,
    scenario: config.scenario,
    evaluatorPersona: config.evaluatorPersona || undefined,
    strictnessLevel: config.strictnessLevel,
    transcript,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    rubric: submission.task.scoringCriteria.map((c: any) => ({
      id: c.id,
      name: c.name,
      description: c.description || undefined,
      maxPoints: c.maxPoints,
    })),
    assets: assets as Parameters<typeof aiService.evaluateSimulation>[1]["assets"],
  }, {
    settingsUserId,
    metadata: {
      submissionId: submission.id,
      taskId: submission.taskId,
      taskInstanceId: submission.taskInstanceId,
      settingsSource: settingsUserId === submission.studentId ? "student_fallback" : "teacher",
    },
  });
  const penalty = computeLatePenalty({
    score: evaluation.totalScore,
    maxScore: evaluation.maxScore,
    dueAt: submission.taskInstance?.dueAt,
    submittedAt: submission.submittedAt,
  });

  // 对话记录与系统凭证对不上，或新教学模式评分证据不足、拿不准：
  // AI 评分只作参考写进 evaluation，不出分、不公布，等老师复核
  // 重新批改时，上次 AI 评分留下的复核原因按这次结果更新；对话对不上的原因一直保留到老师手动评分
  const reasons = evaluation.reviewReasons ?? [];
  const carried = submission.reviewReason && !submission.reviewReason.startsWith(AI_REVIEW_PREFIX) ? submission.reviewReason : null;
  const reviewReason = carried || (reasons.length ? AI_REVIEW_PREFIX + reasons.join("；") : null);
  const held = !!reviewReason;
  await updateSubmissionGrade(submission.id, {
    status: "graded",
    ...(!carried && { reviewReason }),
    score: held ? null : penalty.score,
    maxScore: evaluation.maxScore,
    evaluation: {
      ...(evaluation as unknown as Record<string, unknown>),
      totalScore: penalty.score,
      latePenalty: latePenaltyMetadata(penalty),
    },
    conceptTags: evaluation.conceptTags ?? [],
    releasedAt: held ? null : releasedAt,
  });
  // 写进 ai_grading.complete 留痕，供使用汇总统计「引用对不上」是哪一类、几份交了老师复核
  return {
    heldForReview: held,
    ...("evidenceCheck" in evaluation && evaluation.evidenceCheck ? { evidenceCheck: evaluation.evidenceCheck } : {}),
  };
}

// ============================================
// 测验批改
// ============================================

async function gradeQuiz(submission: SubmissionFull, releasedAt: Date | null) {
  if (!submission.quizSubmission) {
    throw new Error("MISSING_QUIZ_DATA");
  }

  const answers = (submission.quizSubmission.answers as Array<{
    questionId: string;
    selectedOptionIds?: string[];
    textAnswer?: string;
    grade?: { score: number; maxScore: number; correct: boolean; comment: string };
  }>) || [];

  const questions = submission.task.quizQuestions;
  const settingsUserId = getSubmissionSettingsUserId(submission);
  let totalScore = 0;
  let maxScore = 0;
  const breakdown: Array<{
    questionId: string;
    score: number;
    maxScore: number;
    correct: boolean;
    comment: string;
  }> = [];

  for (const question of questions) {
    maxScore += question.points;
    const answer = answers.find((a) => a.questionId === question.id);

    if (!answer) {
      breakdown.push({
        questionId: question.id,
        score: 0,
        maxScore: question.points,
        correct: false,
        comment: "未作答",
      });
      continue;
    }

    // 选择题和判断题：精确匹配
    if (question.type === "single_choice" || question.type === "multiple_choice" || question.type === "true_false") {
      const selected = (answer.selectedOptionIds || []).sort();
      const correct = (question.correctOptionIds || []).sort();
      const isCorrect = JSON.stringify(selected) === JSON.stringify(correct);

      const score = isCorrect ? question.points : 0;
      totalScore += score;

      breakdown.push({
        questionId: question.id,
        score,
        maxScore: question.points,
        correct: isCorrect,
        comment: isCorrect ? "回答正确" : `正确答案: ${correct.join(", ")}`,
      });
    }
    // 简答题：AI 批改
    else if (question.type === "short_answer") {
      try {
        const result = answer.grade ?? await gradeShortAnswer(
          submission.studentId,
          settingsUserId,
          question.prompt,
          answer.textAnswer || "",
          question.correctAnswer || "",
          question.points
        );
        totalScore += result.score;
        breakdown.push({
          questionId: question.id,
          ...result,
        });
      } catch (cause) {
        throw new Error("QUIZ_GRADING_INCOMPLETE", { cause });
      }
    }
  }

  const penalty = computeLatePenalty({
    score: totalScore,
    maxScore,
    dueAt: submission.taskInstance?.dueAt,
    submittedAt: submission.submittedAt,
  });
  // Unit 8: 把 submission 创建时携带的 adaptive masteryReport merge 进 evaluation Json
  const existingEvaluation = submission.quizSubmission?.evaluation as
    | { adaptiveMasteryReport?: unknown }
    | null;
  const adaptiveMasteryReport = existingEvaluation?.adaptiveMasteryReport ?? null;

  const evaluation = {
    totalScore: penalty.score,
    maxScore,
    feedback: appendLatePenaltyFeedback(
      `测验已完成，原始得分 ${totalScore}/${maxScore}`,
      penalty,
    ),
    quizBreakdown: breakdown,
    latePenalty: latePenaltyMetadata(penalty),
    ...(adaptiveMasteryReport
      ? { adaptiveMasteryReport }
      : {}),
  };

  // PR-FIX-3 C4: quiz 也写 conceptTags（best-effort AI 提取，让 insights aggregate 能聚合 quiz 类）
  // 失败不阻塞批改主流程（catch + 空数组）。
  let conceptTags: string[] = [];
  try {
    conceptTags = await extractQuizConceptTags(submission.studentId, settingsUserId, questions);
  } catch (err) {
    console.error("[grading] quiz conceptTags 提取失败（不阻塞）：", err);
  }

  await updateSubmissionGrade(submission.id, {
    status: "graded",
    score: penalty.score,
    maxScore,
    evaluation: evaluation as unknown as Record<string, unknown>,
    conceptTags,
    releasedAt,
  });
}

// PR-FIX-3 C4: AI 从 quiz 题目 prompts 提取 3-5 个金融教学核心概念标签
// （quiz 是确定性批改，没有 AI 评估输出可解析；为聚合统一性单独喂 prompts → tags）
async function extractQuizConceptTags(
  userId: string,
  settingsUserId: string,
  questions: Array<{ prompt: string }>,
): Promise<string[]> {
  if (questions.length === 0) return [];
  const schema = z.object({
    conceptTags: z.array(z.string()).default([]),
  });
  const prompts = questions
    .slice(0, 30)
    .map((q, i) => `${i + 1}. ${q.prompt.slice(0, 200)}`)
    .join("\n");
  const builtPrompt = buildQuizConceptTagsPrompt({
    promptsBlock: prompts,
    totalCount: questions.length,
  });
  const out = await aiService.aiGenerateJSON(
    "quizGrade",
    userId,
    builtPrompt.systemPrompt,
    builtPrompt.userPrompt,
    schema,
    2,
    {
      settingsUserId,
      metadata: { settingsSource: settingsUserId === userId ? "student_fallback" : "teacher" },
      promptVersion: QUIZ_CONCEPT_TAGS_PROMPT_VERSION,
    },
  );
  return Array.isArray(out.conceptTags) ? out.conceptTags.slice(0, 5) : [];
}

export async function gradeShortAnswer(
  userId: string,
  settingsUserId: string,
  prompt: string,
  studentAnswer: string,
  referenceAnswer: string,
  maxPoints: number
): Promise<{ score: number; maxScore: number; correct: boolean; comment: string }> {
  const schema = z.object({
    score: z.number().min(0),
    comment: z.string(),
  });

  const builtPrompt = buildQuizShortAnswerGradePrompt({
    prompt,
    referenceAnswer,
    studentAnswer,
    maxPoints,
  });
  const result = await aiService.aiGenerateJSON(
    "quizGrade",
    userId,
    builtPrompt.systemPrompt,
    builtPrompt.userPrompt,
    schema,
    2,
    {
      settingsUserId,
      metadata: { settingsSource: settingsUserId === userId ? "student_fallback" : "teacher" },
      promptVersion: QUIZ_SHORT_ANSWER_GRADE_PROMPT_VERSION,
    },
  );

  const score = Math.min(Math.max(0, Math.round(result.score)), maxPoints);
  return {
    score,
    maxScore: maxPoints,
    correct: score >= maxPoints * 0.8,
    comment: result.comment,
  };
}

// ============================================
// 主观题批改
// ============================================

async function gradeSubjective(submission: SubmissionFull, releasedAt: Date | null) {
  if (!submission.subjectiveSubmission || !submission.task.subjectiveConfig) {
    throw new Error("MISSING_SUBJECTIVE_DATA");
  }

  const config = submission.task.subjectiveConfig;
  const textAnswer = submission.subjectiveSubmission.textAnswer || "";
  let extractedText = submission.subjectiveSubmission.extractedText || "";
  if (submission.subjectiveSubmission.attachments?.length) {
    const documents: string[] = [];
    for (const attachment of submission.subjectiveSubmission.attachments) {
      const extracted = await extractDocumentText({ buffer: await readStoredFile(attachment.filePath), fileName: attachment.fileName, mimeType: attachment.contentType });
      if (extracted.status !== "ready" || !extracted.text.trim() || extracted.warnings.some(w => w.includes("已截取"))) {
        throw new Error("ATTACHMENT_EXTRACTION_INCOMPLETE");
      }
      documents.push(`附件：${attachment.fileName}\n${extracted.text}`);
    }
    extractedText = documents.join("\n\n");
    if (extractedText.length > 120000) throw new Error("ATTACHMENT_EXTRACTION_INCOMPLETE");
    // Persist source text so teacher can inspect the evidence actually graded.
    await prisma.subjectiveSubmission.update({ where: { submissionId: submission.id }, data: { extractedText } });
  }
  const combinedText = [textAnswer, extractedText].filter(Boolean).join("\n\n");

  if (!combinedText.trim()) {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    await updateSubmissionGrade(submission.id, {
      status: "graded",
      score: 0,
      maxScore: submission.task.scoringCriteria.reduce((sum: number, c: any) => sum + c.maxPoints, 0),
      evaluation: {
        totalScore: 0,
        maxScore: submission.task.scoringCriteria.reduce((sum: number, c: any) => sum + c.maxPoints, 0),
        feedback: "未提交有效内容",
        rubricBreakdown: submission.task.scoringCriteria.map((c: any) => ({
          criterionId: c.id,
          score: 0,
          maxScore: c.maxPoints,
          comment: "未提交",
        })),
      },
      releasedAt,
    });
    /* eslint-enable @typescript-eslint/no-explicit-any */
    return;
  }

  const evaluationSchema = createRubricEvaluationSchema(submission.task.scoringCriteria);

  /* eslint-disable @typescript-eslint/no-explicit-any */
  const rubric = submission.task.scoringCriteria;
  const settingsUserId = getSubmissionSettingsUserId(submission);
  const maxScore = rubric.reduce((sum: number, c: any) => sum + c.maxPoints, 0);

  const builtSubjective = buildSubjectiveGradePrompt({
    evaluatorPersona: config.evaluatorPersona || undefined,
    strictnessLevel: config.strictnessLevel,
    prompt: config.prompt,
    referenceAnswer: config.referenceAnswer || null,
    rubric: rubric.map((r: any) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      maxPoints: r.maxPoints,
    })),
    studentAnswerText: combinedText,
  });

  const result = await aiService.aiGenerateJSON(
    "subjectiveGrade",
    submission.studentId,
    builtSubjective.systemPrompt,
    builtSubjective.userPrompt,
    evaluationSchema,
    2,
    {
      settingsUserId,
      metadata: {
        submissionId: submission.id,
        taskId: submission.taskId,
        taskInstanceId: submission.taskInstanceId,
        settingsSource: settingsUserId === submission.studentId ? "student_fallback" : "teacher",
      },
      promptVersion: SUBJECTIVE_GRADE_PROMPT_VERSION,
    },
  );

  // 标准化
  const breakdown = rubric.map((r: any) => {
    const found = result.rubricBreakdown.find((b) => b.criterionId === r.id);
    return {
      criterionId: r.id,
      score: found ? Math.min(found.score, r.maxPoints) : 0,
      maxScore: r.maxPoints,
      comment: found?.comment || "暂无评语",
    };
  });
  const totalScore = breakdown.reduce((sum: number, b: any) => sum + b.score, 0);
  const conceptTags = Array.isArray(result.conceptTags)
    ? result.conceptTags.slice(0, 5)
    : [];
  const penalty = computeLatePenalty({
    score: totalScore,
    maxScore,
    dueAt: submission.taskInstance?.dueAt,
    submittedAt: submission.submittedAt,
  });
  /* eslint-enable @typescript-eslint/no-explicit-any */

  await updateSubmissionGrade(submission.id, {
    status: "graded",
    score: penalty.score,
    maxScore,
    evaluation: {
      totalScore: penalty.score,
      maxScore,
      feedback: appendLatePenaltyFeedback(result.feedback, penalty),
      rubricBreakdown: breakdown,
      latePenalty: latePenaltyMetadata(penalty),
    },
    conceptTags,
    releasedAt,
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SubmissionFull = any;

function getSubmissionSettingsUserId(submission: SubmissionFull): string {
  return (
    submission.taskInstance?.createdBy ||
    submission.task?.creatorId ||
    submission.studentId
  );
}

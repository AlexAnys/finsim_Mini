import type { z } from "zod";
import type { rubricBreakdownSchema } from "@/lib/validators/submission.schema";

type RubricItem = z.infer<typeof rubricBreakdownSchema>;
type Evaluation = Record<string, unknown>;

// grading.service 的 appendLatePenaltyFeedback 接在评语末尾的那一句
const LATE_NOTE = /\n?已应用迟交扣分 [\d.]+%，原始得分 [\d.]+，扣除 [\d.]+ 分，最终得分 [\d.]+。/;

/**
 * 老师手动评分后，学生公布后看到的评语、分维度得分和迟交说明要和老师给的分对得上：
 * - AI 没批成时写的「批改暂未完成」、全 0 的维度分和报错原因是给老师看的，不留给学生；
 * - 分维度得分以老师保存的为准，AI 引用的原话和点评留着；
 * - 迟交扣分明细和评语末尾那句说明，只在最后得分就是扣分后的分时留着。
 */
export function mergeManualEvaluation(
  prior: Evaluation | null,
  input: { score: number; maxScore: number; feedback?: string; rubricBreakdown?: RubricItem[] },
): Evaluation {
  const { failureReason, latePenalty, ...kept } = prior ?? {};
  const base: Evaluation = failureReason === undefined
    ? kept
    : kept.adaptiveMasteryReport ? { adaptiveMasteryReport: kept.adaptiveMasteryReport } : {};
  const keepsPenalty = (latePenalty as { adjustedScore?: unknown } | undefined)?.adjustedScore === input.score;
  const feedback = input.feedback ?? base.feedback;
  const priorItems = Array.isArray(base.rubricBreakdown) ? (base.rubricBreakdown as RubricItem[]) : [];
  return {
    ...base,
    totalScore: input.score,
    maxScore: input.maxScore,
    ...(feedback !== undefined && { feedback: typeof feedback === "string" && !keepsPenalty ? feedback.replace(LATE_NOTE, "") : feedback }),
    ...(input.rubricBreakdown && {
      rubricBreakdown: input.rubricBreakdown.map((item) => {
        const before = priorItems.find((p) => p.criterionId === item.criterionId);
        return { ...before, ...item, comment: item.comment || before?.comment || "" };
      }),
    }),
    ...(keepsPenalty && { latePenalty }),
  };
}

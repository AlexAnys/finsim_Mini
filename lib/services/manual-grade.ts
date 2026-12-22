import type { z } from "zod";
import type { rubricBreakdownSchema } from "@/lib/validators/submission.schema";

type RubricItem = z.infer<typeof rubricBreakdownSchema>;
type Evaluation = Record<string, unknown>;

// 这些句子是批改程序自己写进评语的，老师改了分就不再成立
const LATE_NOTE = /\n?已应用迟交扣分 [\d.]+%，原始得分 [\d.]+，扣除 [\d.]+ 分，最终得分 [\d.]+。/;
const QUIZ_NOTE = /^测验已完成，原始得分 ([\d.]+)\/[\d.]+\n?/;
const FAILED_NOTE = /^AI 批改暂未完成/;
// ai.service 给拿不准的维度写的点评，是提醒老师的
const FOR_TEACHER = /待教师核对$|需教师补评$/;

/** 去掉 AI 没批成时留下的说明、0 分维度和报错原因；老师自己写过的评语和分数留着。 */
export function withoutFailedGrading(evaluation: Evaluation): Evaluation {
  const { failureReason, ...kept } = evaluation;
  if (failureReason === undefined) return evaluation;
  const { feedback, rubricBreakdown, adaptiveMasteryReport } = kept;
  return {
    ...(adaptiveMasteryReport ? { adaptiveMasteryReport } : {}),
    ...(typeof feedback === "string" && feedback && !FAILED_NOTE.test(feedback) ? { feedback } : {}),
    ...(Array.isArray(rubricBreakdown) && rubricBreakdown.some((item: RubricItem) => item.score > 0) ? { rubricBreakdown } : {}),
  };
}

/**
 * 老师手动评分后，学生公布后看到的评语、分维度得分和迟交说明要和老师保存的对得上：
 * - 分维度得分以老师保存的为准，AI 的点评和引用原话留着；
 * - 迟交扣分明细只在老师没改分（得分就是扣分后的分）时留着，评语里自动写的得分说明同理；
 * - 给老师看的提醒（没批成的说明、「需教师补评」）不留给学生。
 */
export function mergeManualEvaluation(
  prior: Evaluation | null,
  input: { score: number; maxScore: number; feedback?: string; rubricBreakdown?: RubricItem[] },
): Evaluation {
  const { latePenalty, ...base } = withoutFailedGrading(prior ?? {});
  const keepsPenalty = !input.rubricBreakdown && (latePenalty as { adjustedScore?: unknown } | undefined)?.adjustedScore === input.score;
  let feedback = input.feedback ?? base.feedback;
  if (typeof feedback === "string" && !keepsPenalty) {
    feedback = feedback.replace(LATE_NOTE, "").replace(QUIZ_NOTE, (note, score) => (Number(score) === input.score ? note : ""));
  }
  const priorItems = Array.isArray(base.rubricBreakdown) ? (base.rubricBreakdown as RubricItem[]) : [];
  const items = input.rubricBreakdown?.map((item) => {
    const before = priorItems.find((p) => p.criterionId === item.criterionId);
    return { ...before, ...item, comment: item.comment || before?.comment || "" };
  }) ?? priorItems;
  return {
    ...base,
    totalScore: input.score,
    maxScore: input.maxScore,
    ...(feedback !== undefined && { feedback }),
    ...((input.rubricBreakdown || items.length > 0) && { rubricBreakdown: items.map((item) => (FOR_TEACHER.test(item.comment) ? { ...item, comment: "" } : item)) }),
    ...(keepsPenalty && { latePenalty }),
    // 里面的分数是老师给的：批改界面不再标成「AI 建议」
    ...((input.rubricBreakdown || prior?.failureReason !== undefined || input.score !== prior?.totalScore) && { gradedByTeacher: true }),
  };
}

import type { z } from "zod";
import type { rubricBreakdownSchema } from "@/lib/validators/submission.schema";

type RubricItem = z.infer<typeof rubricBreakdownSchema>;
type Evaluation = Record<string, unknown>;

// 这些句子是批改程序自己写进评语的，老师改了分就不再成立
const LATE_NOTE = /\n?已应用迟交扣分 [\d.]+%，原始得分 [\d.]+，扣除 [\d.]+ 分，最终得分 [\d.]+。/;
const QUIZ_NOTE = /^测验已完成，原始得分 ([\d.]+)\/[\d.]+\n?/;
const FAILED_NOTE = /\s*AI 批改暂未完成(?:（模型输出格式异常）)?，请(?:联系老师手动批改|重新批改或手动评分)。\s*/;
// 新教学模式没判出来的维度，批改程序写给老师的提醒：老师照常看到，学生不看
const TEACHER_NOTE = /^(?:部分证据需要教师核对。|对话过长，已交由教师通读原始记录后评阅。|未自动判分，待教师核对|没有可靠分项，需教师补评)\s*/;

const withoutFailedNote = (text: string) => (FAILED_NOTE.test(text) ? text.replace(FAILED_NOTE, "\n").trim() : text);

/** 去掉 AI 没批成时留下的说明、0 分维度和报错原因；老师自己写过的评语和分数留着。 */
export function withoutFailedGrading(evaluation: Evaluation): Evaluation {
  const { failureReason, ...kept } = evaluation;
  if (failureReason === undefined) return evaluation;
  const { rubricBreakdown, adaptiveMasteryReport } = kept;
  const feedback = typeof kept.feedback === "string" ? withoutFailedNote(kept.feedback) : "";
  return {
    ...(adaptiveMasteryReport ? { adaptiveMasteryReport } : {}),
    ...(feedback ? { feedback } : {}),
    ...(Array.isArray(rubricBreakdown) && rubricBreakdown.some((item: RubricItem) => item.score > 0) ? { rubricBreakdown } : {}),
  };
}

/** 公布后学生看到的评估：批改程序写给老师的话都不带，老师自己写的留着。 */
export function studentEvaluation(evaluation: Evaluation, grade: { score: number; maxScore: number }): Evaluation {
  const seen = evaluation.failureReason === undefined ? evaluation : mergeManualEvaluation(evaluation, grade);
  const clean = (text: unknown) => (typeof text === "string" ? withoutFailedNote(text).replace(TEACHER_NOTE, "") : text);
  return {
    ...seen,
    ...("feedback" in seen && { feedback: clean(seen.feedback) }),
    ...(Array.isArray(seen.rubricBreakdown) && { rubricBreakdown: seen.rubricBreakdown.map((item: RubricItem) => ({ ...item, comment: clean(item.comment) })) }),
  };
}

/**
 * 老师手动评分后，学生公布后看到的评语、分维度得分和迟交说明要和老师保存的对得上：
 * - 分维度得分以老师保存的为准，AI 的点评和引用原话留着；
 * - 迟交扣分明细只在老师没改分（得分就是扣分后的分）时留着，评语里自动写的得分说明同理；
 * - AI 没批成时给老师看的说明不留给学生。
 */
export function mergeManualEvaluation(
  prior: Evaluation | null,
  input: { score: number; maxScore: number; feedback?: string; rubricBreakdown?: RubricItem[] },
): Evaluation {
  const { latePenalty, ...base } = withoutFailedGrading(prior ?? {});
  const keepsPenalty = !input.rubricBreakdown && (latePenalty as { adjustedScore?: unknown } | undefined)?.adjustedScore === input.score;
  // 升级前就打开着的批改页，会把 AI 没批成的说明当成老师的评语交回来
  let feedback = input.feedback === undefined ? base.feedback : withoutFailedNote(input.feedback);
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
    ...((input.rubricBreakdown || items.length > 0) && { rubricBreakdown: items }),
    ...(keepsPenalty && { latePenalty }),
    // 里面的分数是老师给的：批改界面不再标成「AI 建议」
    ...((input.rubricBreakdown || prior?.failureReason !== undefined || input.score !== prior?.totalScore) && { gradedByTeacher: true }),
  };
}

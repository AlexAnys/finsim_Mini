import { describe, expect, it } from "vitest";
import { mergeManualEvaluation } from "@/lib/services/manual-grade";
import { stripSubmissionForStudent } from "@/lib/services/submission.service";

const dims = (a: number, b: number, comment = "AI 点评") => [
  { criterionId: "logic", score: a, maxScore: 50, comment, evidence: [{ studentText: "原话", comment: "依据" }] },
  { criterionId: "style", score: b, maxScore: 50, comment, evidence: [] },
];
const saved = (a: number, b: number) => [
  { criterionId: "logic", score: a, maxScore: 50, comment: "" }, { criterionId: "style", score: b, maxScore: 50, comment: "" },
];

describe("老师手动评分后留给学生看的评估", () => {
  it("AI 没批成时的说明、0 分维度和报错原因不留给学生", () => {
    const failed = { totalScore: 0, maxScore: 100, feedback: "AI 批改暂未完成，请联系老师手动批改。", failureReason: "AI_TIMEOUT", rubricBreakdown: dims(0, 0, "批改失败") };
    const out = mergeManualEvaluation(failed, { score: 85, maxScore: 100, feedback: "", rubricBreakdown: saved(40, 45) });
    expect(JSON.stringify(out)).not.toMatch(/联系老师|暂未完成|批改失败|failureReason/);
    expect(out).toMatchObject({ totalScore: 85, maxScore: 100, feedback: "", rubricBreakdown: [{ score: 40 }, { score: 45 }] });
    // 只传总分的调用也一样
    expect(mergeManualEvaluation(failed, { score: 85, maxScore: 100 })).toEqual({ totalScore: 85, maxScore: 100 });
  });

  it("分维度得分按老师保存的，AI 的点评和引用原话留着", () => {
    const out = mergeManualEvaluation({ totalScore: 70, maxScore: 100, feedback: "不错", rubricBreakdown: dims(30, 40) }, { score: 85, maxScore: 100, feedback: "不错", rubricBreakdown: saved(45, 40) });
    expect(out.rubricBreakdown).toEqual([{ ...dims(45, 40)[0] }, { ...dims(45, 40)[1] }]);
  });

  it("老师清空评语，学生就看不到 AI 的评语", () => {
    expect(mergeManualEvaluation({ feedback: "AI 评语" }, { score: 1, maxScore: 2, feedback: "" }).feedback).toBe("");
    expect(mergeManualEvaluation({ feedback: "AI 评语" }, { score: 1, maxScore: 2 }).feedback).toBe("AI 评语");
  });

  it("迟交扣分说明只在得分就是扣分后的分时留着", () => {
    const latePenalty = { applied: true, originalScore: 85, penaltyAmount: 17, adjustedScore: 68, rate: 0.2 };
    expect(mergeManualEvaluation({ latePenalty }, { score: 68, maxScore: 100 }).latePenalty).toEqual(latePenalty);
    expect(mergeManualEvaluation({ latePenalty }, { score: 85, maxScore: 100 })).not.toHaveProperty("latePenalty");
    const feedback = "思路清楚\n已应用迟交扣分 20%，原始得分 85，扣除 17 分，最终得分 68。";
    expect(mergeManualEvaluation({ latePenalty, feedback }, { score: 85, maxScore: 100, feedback }).feedback).toBe("思路清楚");
    expect(mergeManualEvaluation({ latePenalty, feedback }, { score: 68, maxScore: 100, feedback }).feedback).toBe(feedback);
  });

  it("测验的逐题结果和自适应掌握度报告留着，批改失败后也留着掌握度报告", () => {
    const report = { weakestTopics: ["久期"] };
    expect(mergeManualEvaluation({ quizBreakdown: [{ questionId: "q" }], adaptiveMasteryReport: report }, { score: 9, maxScore: 10 }))
      .toMatchObject({ quizBreakdown: [{ questionId: "q" }], adaptiveMasteryReport: report, totalScore: 9 });
    expect(mergeManualEvaluation({ failureReason: "x", feedback: "失败", adaptiveMasteryReport: report }, { score: 9, maxScore: 10 }))
      .toEqual({ adaptiveMasteryReport: report, totalScore: 9, maxScore: 10 });
  });

  it("以前留下的失败说明，公布后也不给学生看", () => {
    const row = { status: "graded", releasedAt: new Date(), score: 85, maxScore: 100, subjectiveSubmission: { textAnswer: "答案", evaluation: { totalScore: 85, maxScore: 100, feedback: "AI 批改暂未完成，请联系老师手动批改。", failureReason: "AI_TIMEOUT", rubricBreakdown: dims(0, 0, "批改失败") } } };
    const seen = stripSubmissionForStudent(row);
    expect(seen.subjectiveSubmission).toEqual({ textAnswer: "答案", evaluation: { totalScore: 85, maxScore: 100 } });
    expect(row.subjectiveSubmission.evaluation.failureReason).toBe("AI_TIMEOUT");
  });
});

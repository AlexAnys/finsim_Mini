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
    expect(mergeManualEvaluation(failed, { score: 85, maxScore: 100 })).toEqual({ totalScore: 85, maxScore: 100, gradedByTeacher: true });
  });

  it("分维度得分按老师保存的，AI 的点评和引用原话留着", () => {
    const out = mergeManualEvaluation({ totalScore: 70, maxScore: 100, feedback: "不错", rubricBreakdown: dims(30, 40) }, { score: 85, maxScore: 100, feedback: "不错", rubricBreakdown: saved(45, 40) });
    expect(out.rubricBreakdown).toEqual([{ ...dims(45, 40)[0] }, { ...dims(45, 40)[1] }]);
    // 明确传空的，就是清掉旧的分维度得分
    expect(mergeManualEvaluation({ rubricBreakdown: dims(30, 40) }, { score: 85, maxScore: 100, rubricBreakdown: [] }).rubricBreakdown).toEqual([]);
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
    // 老师改了各维度、合计恰好也是 68：那是老师给的分，不是「85 扣掉 17」
    const edited = mergeManualEvaluation({ latePenalty, feedback, rubricBreakdown: dims(45, 40) }, { score: 68, maxScore: 100, feedback, rubricBreakdown: saved(38, 30) });
    expect(edited).toMatchObject({ feedback: "思路清楚", rubricBreakdown: [{ score: 38 }, { score: 30 }] });
    expect(edited).not.toHaveProperty("latePenalty");
  });

  it("测验的逐题结果和自适应掌握度报告留着，批改失败后也留着掌握度报告", () => {
    const report = { weakestTopics: ["久期"] };
    expect(mergeManualEvaluation({ quizBreakdown: [{ questionId: "q" }], adaptiveMasteryReport: report }, { score: 9, maxScore: 10 }))
      .toMatchObject({ quizBreakdown: [{ questionId: "q" }], adaptiveMasteryReport: report, totalScore: 9 });
    expect(mergeManualEvaluation({ failureReason: "x", feedback: "AI 批改暂未完成，请重新批改或手动评分。", adaptiveMasteryReport: report }, { score: 9, maxScore: 10 }))
      .toEqual({ adaptiveMasteryReport: report, totalScore: 9, maxScore: 10, gradedByTeacher: true });
  });

  it("测验改了分，评语里自动写的「原始得分」不再留着；老师自己写的留着", () => {
    const feedback = "测验已完成，原始得分 2/4\n第二题再看看";
    expect(mergeManualEvaluation({ totalScore: 2 }, { score: 4, maxScore: 4, feedback }).feedback).toBe("第二题再看看");
    expect(mergeManualEvaluation({ totalScore: 2 }, { score: 2, maxScore: 4, feedback }).feedback).toBe(feedback);
  });

  it("只改了评语的，仍算 AI 给的分；动过分数的标成老师给的", () => {
    const prior = { totalScore: 70, maxScore: 100, feedback: "不错", rubricBreakdown: dims(30, 40) };
    expect(mergeManualEvaluation(prior, { score: 70, maxScore: 100, feedback: "很好" })).toEqual({ ...prior, feedback: "很好" });
    expect(mergeManualEvaluation(prior, { score: 70, maxScore: 100, rubricBreakdown: saved(35, 35) }).gradedByTeacher).toBe(true);
  });

  it("升级前就打开着的批改页把失败说明当评语交回来，也不留给学生；老师写在前面、后面的话都留着", () => {
    const note = "AI 批改暂未完成，请联系老师手动批改。";
    const save = (feedback: string) => mergeManualEvaluation({ failureReason: "x", feedback: note }, { score: 80, maxScore: 100, feedback }).feedback;
    expect(save(note)).toBe("");
    expect(save(`预算列得清楚\n${note}`)).toBe("预算列得清楚");
    expect(save(`${note}预算列得清楚`)).toBe("预算列得清楚");
    expect(save(`先肯定。\n\n${note}\n再改进。`)).toBe("先肯定。\n再改进。");
    expect(save(" 老师的话，前后空格照留 ")).toBe(" 老师的话，前后空格照留 ");
    // 已经这样存下来的，公布后也不给学生看
    const row = { status: "graded", releasedAt: new Date(), score: 80, maxScore: 100, subjectiveSubmission: { evaluation: { totalScore: 80, maxScore: 100, feedback: `预算列得清楚\n${note}` } } };
    expect(stripSubmissionForStudent(row).subjectiveSubmission.evaluation.feedback).toBe("预算列得清楚");
  });

  it("以前留下的失败说明，公布后也不给学生看", () => {
    const row = { status: "graded", releasedAt: new Date(), score: 85, maxScore: 100, subjectiveSubmission: { textAnswer: "答案", evaluation: { totalScore: 85, maxScore: 100, feedback: "AI 批改暂未完成，请联系老师手动批改。", failureReason: "AI_TIMEOUT", rubricBreakdown: dims(0, 0, "批改失败") } } };
    const seen = stripSubmissionForStudent(row);
    expect(seen.subjectiveSubmission).toEqual({ textAnswer: "答案", evaluation: { totalScore: 85, maxScore: 100, gradedByTeacher: true } });
    expect(row.subjectiveSubmission.evaluation.failureReason).toBe("AI_TIMEOUT");
    // 老师当时自己写的评语不能跟着没了
    row.subjectiveSubmission.evaluation.feedback = "预算列得清楚";
    expect(stripSubmissionForStudent(row).subjectiveSubmission.evaluation).toMatchObject({ totalScore: 85, feedback: "预算列得清楚" });
    // 接着失败说明往下写的也一样：只去掉那一句
    for (const note of ["AI 批改暂未完成，请联系老师手动批改。", "AI 批改暂未完成（模型输出格式异常），请重新批改或手动评分。"]) {
      row.subjectiveSubmission.evaluation.feedback = `${note}\n预算列得清楚`;
      expect(stripSubmissionForStudent(row).subjectiveSubmission.evaluation.feedback).toBe("预算列得清楚");
    }
  });
});

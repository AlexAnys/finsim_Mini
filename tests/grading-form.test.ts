import { describe, expect, it } from "vitest";
import { gradePayload, gradingForm, type GradeEvaluation } from "@/components/instance-detail/grading-form";
import { mergeManualEvaluation } from "@/lib/services/manual-grade";

const criteria = [{ id: "logic", name: "逻辑", maxPoints: 60 }, { id: "style", name: "表达", maxPoints: 40 }];
const dims = (a: number, b: number) => [{ criterionId: "logic", score: a, maxScore: 60, comment: "" }, { criterionId: "style", score: b, maxScore: 40, comment: "" }];
const essay = (over: { status?: string; score?: number | null; evaluation?: GradeEvaluation | null; reviewReason?: string }) => ({
  status: over.status ?? "graded", score: over.score === undefined ? 70 : over.score, maxScore: 100, reviewReason: over.reviewReason ?? null,
  task: { taskType: "subjective", scoringCriteria: criteria }, subjectiveSubmission: { evaluation: over.evaluation === undefined ? { totalScore: 70, maxScore: 100, feedback: "AI 评语", rubricBreakdown: dims(40, 30) } : over.evaluation },
});
const quiz = (over: { score: number; maxScore: number; evaluation: GradeEvaluation }) => ({
  status: "graded", score: over.score, maxScore: over.maxScore, task: { taskType: "quiz", scoringCriteria: criteria, quizQuestions: [{ points: 2 }, { points: 2 }, { points: 2 }] }, quizSubmission: { evaluation: over.evaluation },
});
const breakdown = [{ maxScore: 2 }, { maxScore: 2 }];
/** 打开后什么分数都不动就保存 */
const saveUntouched = (d: Parameters<typeof gradingForm>[0], feedback?: string) => {
  const form = gradingForm(d);
  return gradePayload(form, { scores: form.scores, total: -1, scoreTouched: false, feedback: feedback ?? form.feedback });
};

describe("批改抽屉：没动分数就保存，得分不变", () => {
  it("迟交已扣分的、以前手动评过维度对不上的、评分标准后来换掉的，都保持原来的得分和分维度", () => {
    for (const [score, evaluation] of [
      [68, { totalScore: 68, maxScore: 100, feedback: "好", rubricBreakdown: dims(45, 40) }],
      [85, { totalScore: 85, maxScore: 100, feedback: "好", rubricBreakdown: dims(40, 30) }],
      [70, { totalScore: 70, maxScore: 100, feedback: "好", rubricBreakdown: [{ criterionId: "gone", score: 70, maxScore: 100 }] }],
    ] as Array<[number, GradeEvaluation]>) {
      expect(saveUntouched(essay({ score, evaluation }), "改个错字")).toEqual({ score, maxScore: 100, feedback: "改个错字" });
    }
  });

  it("测验按题目的满分，配了评分维度也不会变成 0", () => {
    const d = quiz({ score: 3, maxScore: 4, evaluation: { totalScore: 3, maxScore: 4, feedback: "", quizBreakdown: breakdown } });
    expect(gradingForm(d)).toMatchObject({ criteria: [], plainScore: 3, totalMax: 4 });
    expect(saveUntouched(d)).toEqual({ score: 3, maxScore: 4, feedback: "" });
  });

  it("被旧问题存成 0/100 的测验，满分能改回来", () => {
    const form = gradingForm(quiz({ score: 0, maxScore: 100, evaluation: { totalScore: 2, maxScore: 4, quizBreakdown: breakdown } }));
    expect(form).toMatchObject({ plainScore: 2, totalMax: 4, saved: { score: 0, maxScore: 100 } });
    expect(gradePayload(form, { scores: {}, total: 2, scoreTouched: true, feedback: "" })).toEqual({ score: 2, maxScore: 4, feedback: "" });
    expect(gradingForm(quiz({ score: 0, maxScore: 100, evaluation: { totalScore: 0, maxScore: 100, quizBreakdown: breakdown } })).totalMax).toBe(4);
  });

  it("以前 AI 没批成、老师手动评过的：显示老师的评语和得分", () => {
    const evaluation = { totalScore: 85, maxScore: 100, feedback: "预算列得清楚", failureReason: "AI_TIMEOUT", rubricBreakdown: dims(0, 0) };
    const form = gradingForm(essay({ score: 85, evaluation }));
    expect(form).toMatchObject({ feedback: "预算列得清楚", saved: { score: 85 }, evaluation: { totalScore: 85, gradedByTeacher: true } });
    expect(saveUntouched(essay({ score: 85, evaluation }))).toEqual({ score: 85, maxScore: 100, feedback: "预算列得清楚" });
    // 当时是接着失败说明往下写的：打开时只去掉那一句，不改就保存也不会丢
    const appended = { ...evaluation, feedback: "AI 批改暂未完成，请联系老师手动批改。\n预算列得清楚" };
    expect(saveUntouched(essay({ score: 85, evaluation: appended }))).toEqual({ score: 85, maxScore: 100, feedback: "预算列得清楚" });
  });
});

describe("批改抽屉：老师给的分以合计为准", () => {
  it("改过分数的带上各维度；清空的评语也发出去", () => {
    expect(gradePayload(gradingForm(essay({})), { scores: { logic: 50, style: 35 }, total: 85, scoreTouched: true, feedback: " " }))
      .toEqual({ score: 85, maxScore: 100, feedback: "", rubricBreakdown: dims(50, 35) });
  });

  it("还没出分的（AI 没批成、等复核、撤销过的）不用动也按合计保存", () => {
    const waiting = [
      essay({ status: "failed", score: 0, evaluation: { totalScore: 0, feedback: "AI 批改暂未完成，请重新批改或手动评分。", failureReason: "x", rubricBreakdown: dims(0, 0) } }),
      essay({ score: 70, reviewReason: "有 1 处与系统记录不符" }),
      essay({ status: "submitted", score: null }),
    ];
    expect(waiting.map((d) => gradingForm(d).saved)).toEqual([null, null, null]);
    expect(gradingForm(waiting[0])).toMatchObject({ evaluation: null, feedback: "" });
    const form = gradingForm(waiting[1]);
    expect(gradePayload(form, { scores: form.scores, total: 70, scoreTouched: false, feedback: "好" })).toMatchObject({ score: 70, rubricBreakdown: dims(40, 30) });
  });

  it("保存后再打开，显示的就是刚保存的，不再标成 AI 建议", () => {
    const before = essay({});
    const payload = gradePayload(gradingForm(before), { scores: { logic: 50, style: 35 }, total: 85, scoreTouched: true, feedback: "很好" });
    const after = essay({ score: 85, evaluation: mergeManualEvaluation(before.subjectiveSubmission.evaluation as never, payload) as GradeEvaluation });
    expect(gradingForm(after)).toMatchObject({ scores: { logic: 50, style: 35 }, feedback: "很好", saved: { score: 85 }, evaluation: { gradedByTeacher: true } });
  });

  it("附件读不出字的，告诉老师打开附件手动评分，不再叫他重试", () => {
    const failed = (failureReason: string) => gradingForm(essay({ status: "failed", score: null, evaluation: { totalScore: 0, maxScore: 100, feedback: "", failureReason } as never })).failedHint;
    expect(failed("ATTACHMENT_EXTRACTION_INCOMPLETE")).toMatch(/附件里的字读不全.*重试多半也不行.*手动评分/);
    expect(failed("AI_SERVICE_ERROR")).toContain("回到列表点「重试」");
  });
});

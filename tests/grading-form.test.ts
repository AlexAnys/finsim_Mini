import { describe, expect, it } from "vitest";
import { gradePayload, gradingForm, hasUnsavedGrade, lateSaveNote, type GradeEvaluation } from "@/components/instance-detail/grading-form";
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

describe("批改抽屉：迟交扣过分、还没出分的（等老师复核、撤销过批改）", () => {
  const latePenalty = { applied: true, rate: 0.2, originalScore: 85, penaltyAmount: 17, adjustedScore: 68, label: "迟交扣分 20%" };
  const lateNote = "思路清楚\n已应用迟交扣分 20%，原始得分 85，扣除 17 分，最终得分 68。";
  const lateEvaluation: GradeEvaluation = { totalScore: 68, maxScore: 100, feedback: lateNote, latePenalty, rubricBreakdown: dims(50, 35) };
  const held = (evaluation: GradeEvaluation = lateEvaluation) => essay({ score: null, reviewReason: "AI 拿不准：引用核对不上", evaluation });
  const ungraded = { ...held(), status: "submitted", reviewReason: null, maxScore: null };
  /** 按抽屉的算法：合计 = 各维度相加；返回发给服务端的内容、保存按钮旁的说明、学生公布后看到的评估 */
  const save = (d: Parameters<typeof gradingForm>[0], changed?: Record<string, number>) => {
    const form = gradingForm(d);
    const scores = { ...form.scores, ...changed };
    const input = { scores, total: form.criteria.length ? Object.values(scores).reduce((a, b) => a + b, 0) : form.plainScore, scoreTouched: !!changed };
    const payload = gradePayload(form, { ...input, feedback: form.feedback });
    return { payload, note: lateSaveNote(form, input), stored: mergeManualEvaluation(form.evaluation as never, payload) };
  };

  it("老师没动分数就保存：保留扣过迟交的分，学生看到的迟交明细和分维度得分都对得上", () => {
    for (const d of [held(), ungraded]) {
      const { payload, note, stored } = save(d);
      expect(payload).toEqual({ score: 68, maxScore: 100, feedback: lateNote });
      expect(note).toEqual({ score: 68, maxScore: 100, keepsPenalty: true, ratePercent: 20 });
      expect(stored).toMatchObject({ totalScore: 68, latePenalty, feedback: lateNote, rubricBreakdown: dims(50, 35) });
    }
  });

  it("老师动过分数：以老师给的合计为准，不再扣迟交分；数字改回原样也算动过", () => {
    const changed = save(held(), { logic: 52 });
    expect(changed.payload).toMatchObject({ score: 87, maxScore: 100, rubricBreakdown: dims(52, 35) });
    expect(changed.note).toEqual({ score: 87, maxScore: 100, keepsPenalty: false, ratePercent: 20 });
    expect(changed.stored).not.toHaveProperty("latePenalty");
    expect(changed.stored.feedback).toBe("思路清楚");
    const retyped = save(held(), { logic: 50 });
    expect(retyped.payload).toMatchObject({ score: 85, rubricBreakdown: dims(50, 35) });
    expect(retyped.note).toMatchObject({ score: 85, keepsPenalty: false });
    // 改完的合计碰巧等于扣过的分：分数一样，但迟交明细不再留，页面不能写「已扣迟交」
    const sameTotal = save(held(), { logic: 33 });
    expect(sameTotal.payload).toMatchObject({ score: 68, rubricBreakdown: dims(33, 35) });
    expect(sameTotal.note).toMatchObject({ score: 68, keepsPenalty: false });
    expect(sameTotal.stored).not.toHaveProperty("latePenalty");
  });

  it("各维度和原始分对不上、评分标准的满分后来改过：没动就还是 AI 当时扣过的分和满分", () => {
    expect(save(held({ ...lateEvaluation, rubricBreakdown: dims(30, 30) })).payload).toEqual({ score: 68, maxScore: 100, feedback: lateNote });
    const bigger = { ...held(), task: { taskType: "subjective", scoringCriteria: [{ id: "logic", name: "逻辑", maxPoints: 80 }, criteria[1]] } };
    expect(gradingForm(bigger)).toMatchObject({ totalMax: 120, lateKept: { score: 68, maxScore: 100 } });
  });

  it("不能当成扣过的分：AI 没批成的、没迟交的、总分已经不是扣后分的，仍按合计保存，页面也不多说", () => {
    const failed = essay({ status: "failed", score: 0, evaluation: { totalScore: 0, maxScore: 100, feedback: "", failureReason: "AI_TIMEOUT", latePenalty, rubricBreakdown: dims(0, 0) } });
    const onTime = held({ ...lateEvaluation, totalScore: 85, feedback: "思路清楚", latePenalty: { ...latePenalty, applied: false, penaltyAmount: 0, adjustedScore: 85 } });
    const changedBefore = held({ ...lateEvaluation, totalScore: 80 });
    for (const d of [failed, onTime, changedBefore, essay({ reviewReason: "有 1 处与系统记录不符" })]) {
      const form = gradingForm(d);
      expect(form.lateKept).toBeNull();
      const { payload, note } = save(d);
      expect(payload).toMatchObject({ score: form.scores.logic + form.scores.style, rubricBreakdown: dims(form.scores.logic, form.scores.style) });
      expect(note).toBeNull();
      expect(save(d, { logic: 10 }).note).toBeNull();
    }
  });

  it("测验只有一个总分，本来就是扣过的：没动、改回原数都留着迟交明细，改成别的分就不再扣", () => {
    const d = { ...quiz({ score: 0, maxScore: 4, evaluation: { totalScore: 3.2, maxScore: 4, feedback: "", quizBreakdown: breakdown, latePenalty: { ...latePenalty, originalScore: 4, penaltyAmount: 0.8, adjustedScore: 3.2 } } }), score: null, reviewReason: "需复核" };
    const form = gradingForm(d);
    expect(form).toMatchObject({ plainScore: 3.2, lateKept: { score: 3.2, maxScore: 4 } });
    const at = (total: number, scoreTouched: boolean) => lateSaveNote(form, { scores: {}, total, scoreTouched });
    expect(gradePayload(form, { scores: {}, total: 3.2, scoreTouched: false, feedback: "" })).toEqual({ score: 3.2, maxScore: 4, feedback: "" });
    expect(at(3.2, false)).toMatchObject({ score: 3.2, maxScore: 4, keepsPenalty: true });
    expect(at(4, true)).toMatchObject({ score: 4, keepsPenalty: false });
    expect(at(3.2, true)).toMatchObject({ score: 3.2, keepsPenalty: true });
  });

  it("已经出分的照旧：没动得分不变，保存按钮旁的说明和它一致；没有迟交的不出说明", () => {
    const graded = essay({ score: 68, evaluation: lateEvaluation });
    expect(gradingForm(graded)).toMatchObject({ saved: { score: 68, maxScore: 100 }, lateKept: null });
    expect(save(graded)).toMatchObject({ payload: { score: 68, maxScore: 100, feedback: lateNote }, note: { score: 68, keepsPenalty: true } });
    expect(save(graded, { logic: 52 }).note).toMatchObject({ score: 87, keepsPenalty: false });
    // 旧数据：得分不是扣过的分，没动就保存仍是原来的得分，不说迟交
    expect(save(essay({ score: 40, evaluation: lateEvaluation }))).toMatchObject({ payload: { score: 40 }, note: null });
    expect(save(essay({})).note).toBeNull();
    expect(save(essay({}), { logic: 50 }).note).toBeNull();
  });
});

describe("批改抽屉：老师给的分以合计为准", () => {
  it("改过分数的带上各维度；清空的评语也发出去", () => {
    expect(gradePayload(gradingForm(essay({})), { scores: { logic: 50, style: 35 }, total: 85, scoreTouched: true, feedback: " " }))
      .toEqual({ score: 85, maxScore: 100, feedback: "", rubricBreakdown: dims(50, 35) });
  });

  it("还没出分、没有迟交扣分的（AI 没批成、等复核、撤销过的）不用动也按合计保存", () => {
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

  it("改过分数或评语才算没保存；没动过、只多了空格的不算", () => {
    const form = gradingForm(essay({ evaluation: { totalScore: 70, maxScore: 100, feedback: "不错", rubricBreakdown: dims(40, 30) } }));
    expect(hasUnsavedGrade(form, { scoreTouched: false, feedback: "不错" })).toBe(false);
    expect(hasUnsavedGrade(form, { scoreTouched: false, feedback: "不错 \n" })).toBe(false);
    expect(hasUnsavedGrade(form, { scoreTouched: true, feedback: "不错" })).toBe(true);
    expect(hasUnsavedGrade(form, { scoreTouched: false, feedback: "" })).toBe(true); // 清空评语也是改
  });

  it("附件读不出字的，告诉老师打开附件手动评分，不再叫他重试", () => {
    const failed = (failureReason: string) => gradingForm(essay({ status: "failed", score: null, evaluation: { totalScore: 0, maxScore: 100, feedback: "", failureReason } as never })).failedHint;
    expect(failed("ATTACHMENT_EXTRACTION_INCOMPLETE")).toMatch(/附件里的字读不全.*打开附件看过后手动评分/);
    expect(failed("AI_SERVICE_ERROR")).toContain("回到列表点「重试」");
  });
});

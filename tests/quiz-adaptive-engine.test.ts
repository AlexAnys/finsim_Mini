import { describe, it, expect } from "vitest";
import {
  buildAdaptiveState,
  buildMasteryReport,
  selectNextQuestion,
  shouldStop,
  withCurrentTags,
  TYPE_COEFFICIENT,
  updateAbility,
  type AdaptiveQuestionBank,
  type AdaptiveQuizConfig,
  type AdaptiveState,
} from "@/lib/services/quiz-adaptive.service";

const config: AdaptiveQuizConfig = {
  maxQuestions: 8,
  startDifficulty: 5,
  difficultyStep: 1,
};

function q(
  id: string,
  type: AdaptiveQuestionBank["type"],
  difficulty: number,
  tags: string[],
): AdaptiveQuestionBank {
  return { id, type, difficulty, knowledgeTagIds: tags };
}

describe("TYPE_COEFFICIENT", () => {
  it("matches 用户决策 #1：判断 0.3 / 单选 0.5 / 多选 0.8 / 简答 0.9", () => {
    expect(TYPE_COEFFICIENT.true_false).toBe(0.3);
    expect(TYPE_COEFFICIENT.single_choice).toBe(0.5);
    expect(TYPE_COEFFICIENT.multiple_choice).toBe(0.8);
    expect(TYPE_COEFFICIENT.short_answer).toBe(0.9);
  });
});

describe("updateAbility", () => {
  it("答对 → ability 增加；答错 → ability 减少", () => {
    const state: AdaptiveState = { abilities: new Map(), answeredIds: new Set() };
    const question = q("q1", "single_choice", 5, ["KP-A"]);

    updateAbility(state, question, true, config);
    const after1 = state.abilities.get("KP-A")!;
    expect(after1.ability).toBeGreaterThan(0.5);

    updateAbility(state, question, false, config);
    const after2 = state.abilities.get("KP-A")!;
    expect(after2.ability).toBeLessThan(after1.ability);
  });

  it("题型系数影响 delta 大小（简答 > 多选 > 单选 > 判断）", () => {
    const tf: AdaptiveState = { abilities: new Map(), answeredIds: new Set() };
    const sc: AdaptiveState = { abilities: new Map(), answeredIds: new Set() };
    const mc: AdaptiveState = { abilities: new Map(), answeredIds: new Set() };
    const sa: AdaptiveState = { abilities: new Map(), answeredIds: new Set() };

    updateAbility(tf, q("q1", "true_false", 5, ["KP"]), true, config);
    updateAbility(sc, q("q2", "single_choice", 5, ["KP"]), true, config);
    updateAbility(mc, q("q3", "multiple_choice", 5, ["KP"]), true, config);
    updateAbility(sa, q("q4", "short_answer", 5, ["KP"]), true, config);

    const deltaTF = tf.abilities.get("KP")!.ability - 0.5;
    const deltaSC = sc.abilities.get("KP")!.ability - 0.5;
    const deltaMC = mc.abilities.get("KP")!.ability - 0.5;
    const deltaSA = sa.abilities.get("KP")!.ability - 0.5;

    expect(deltaTF).toBeLessThan(deltaSC);
    expect(deltaSC).toBeLessThan(deltaMC);
    expect(deltaMC).toBeLessThan(deltaSA);
  });

  it("无 knowledgeTagIds 题目归入 '未分类' 桶", () => {
    const state: AdaptiveState = { abilities: new Map(), answeredIds: new Set() };
    updateAbility(state, q("q1", "single_choice", 5, []), true, config);
    expect(state.abilities.has("未分类")).toBe(true);
  });

  it("confidence 随答题数增加（4 题 → 1.0 封顶）", () => {
    const state: AdaptiveState = { abilities: new Map(), answeredIds: new Set() };
    for (let i = 0; i < 4; i++) {
      updateAbility(state, q(`q${i}`, "single_choice", 5, ["KP"]), true, config);
    }
    expect(state.abilities.get("KP")!.confidence).toBe(1);
  });
});

describe("selectNextQuestion", () => {
  const bank = [
    q("q1", "single_choice", 5, ["KP-A"]),
    q("q2", "multiple_choice", 5, ["KP-B"]),
    q("q3", "short_answer", 6, ["KP-C"]),
    q("q4", "single_choice", 4, ["KP-A"]),
    q("q5", "true_false", 3, ["KP-B"]),
  ];

  it("第一题优先选未覆盖知识点", () => {
    const state: AdaptiveState = { abilities: new Map(), answeredIds: new Set() };
    const next = selectNextQuestion(state, bank, config);
    expect(next).not.toBeNull();
    // 任何 question 都未覆盖 → 应选其一
    expect(["q1", "q2", "q3", "q4", "q5"]).toContain(next!.id);
  });

  it("已覆盖 KP-A 后，选 KP-B 或 KP-C 而非 KP-A", () => {
    const state = buildAdaptiveState(
      [{ questionId: "q1", correct: true }],
      bank,
      config,
    );
    const next = selectNextQuestion(state, bank, config);
    expect(next).not.toBeNull();
    expect(next!.knowledgeTagIds!.some((t) => t !== "KP-A")).toBe(true);
  });

  it("全覆盖后，倾向选最弱 KP 的题", () => {
    // 让 KP-A 答错（变弱），KP-B 答对（保持）
    const state = buildAdaptiveState(
      [
        { questionId: "q1", correct: false }, // KP-A 弱
        { questionId: "q2", correct: true }, // KP-B 强
        { questionId: "q3", correct: true }, // KP-C 强
      ],
      bank,
      config,
    );
    const next = selectNextQuestion(state, bank, config);
    expect(next).not.toBeNull();
    // 应选 q4（KP-A 的另一题）而非 q5（KP-B）
    expect(next!.id).toBe("q4");
  });

  it("已答题不再返回", () => {
    const state = buildAdaptiveState(
      [
        { questionId: "q1", correct: true },
        { questionId: "q2", correct: true },
      ],
      bank,
      config,
    );
    const next = selectNextQuestion(state, bank, config);
    expect(next).not.toBeNull();
    expect(["q3", "q4", "q5"]).toContain(next!.id);
  });

  it("题库耗尽时返回 null", () => {
    const state = buildAdaptiveState(
      bank.map((q) => ({ questionId: q.id, correct: true })),
      bank,
      config,
    );
    const next = selectNextQuestion(state, bank, config);
    expect(next).toBeNull();
  });
});

describe("shouldStop：只在答满题数时结束", () => {
  const bank = [
    q("q1", "single_choice", 5, ["A"]),
    q("q2", "single_choice", 5, ["B"]),
    q("q3", "single_choice", 5, ["C"]),
    q("q4", "single_choice", 5, ["A"]),
    q("q5", "single_choice", 5, ["B"]),
    q("q6", "single_choice", 5, ["C"]),
  ];
  const all = bank.map((b) => ({ questionId: b.id, correct: false }));

  it("答了 6 题、3 个知识点各考过 2 次，没到题数也不结束（以前到这里就结束了）", () => {
    const state = buildAdaptiveState(all, bank, config);
    expect(state.abilities.size).toBe(3);
    expect(Array.from(state.abilities.values()).every((a) => a.questionsAnswered === 2)).toBe(true);
    expect(shouldStop(state, config)).toBe(false);
  });

  it("答满老师设的题数就结束", () => {
    const cfg = { ...config, maxQuestions: 2 };
    expect(shouldStop(buildAdaptiveState(all.slice(0, 1), bank, cfg), cfg)).toBe(false);
    expect(shouldStop(buildAdaptiveState(all.slice(0, 2), bank, cfg), cfg)).toBe(true);
  });
});

describe("买力诊断完整路径：3 KP × 8 题（spec 字面要求）", () => {
  it("8 题路径覆盖 ≥3 distinct KP", () => {
    const bank: AdaptiveQuestionBank[] = [
      q("Q-A1", "single_choice", 5, ["KP-储蓄"]),
      q("Q-A2", "multiple_choice", 6, ["KP-储蓄"]),
      q("Q-B1", "single_choice", 5, ["KP-投资"]),
      q("Q-B2", "short_answer", 7, ["KP-投资"]),
      q("Q-C1", "single_choice", 5, ["KP-保险"]),
      q("Q-C2", "multiple_choice", 6, ["KP-保险"]),
      q("Q-D1", "true_false", 3, ["KP-储蓄"]),
      q("Q-D2", "single_choice", 4, ["KP-投资"]),
    ];
    const state: AdaptiveState = { abilities: new Map(), answeredIds: new Set() };
    const history: Array<{ questionId: string; correct: boolean }> = [];
    let questionsAsked = 0;

    while (!shouldStop(state, config) && questionsAsked < 8) {
      const next = selectNextQuestion(state, bank, config);
      if (!next) break;
      const correct = questionsAsked % 2 === 0; // 模拟答对率 50%
      history.push({ questionId: next.id, correct });
      updateAbility(state, next, correct, config);
      state.answeredIds.add(next.id);
      questionsAsked++;
    }

    expect(state.abilities.size).toBeGreaterThanOrEqual(3);
    expect(state.answeredIds.size).toBeLessThanOrEqual(8);
  });

  it("掌握报告：只看每个知识点答了几题、对了几题，百分比和结论用同一个数", () => {
    const bank = [
      q("A1", "single_choice", 5, ["KP-储蓄"]), q("A2", "true_false", 1, ["KP-储蓄"]),
      q("B1", "single_choice", 5, ["KP-投资"]), q("B2", "short_answer", 5, ["KP-投资"]),
      q("C1", "single_choice", 5, ["KP-保险"]), q("C2", "multiple_choice", 5, ["KP-保险"]),
    ];
    const history = [
      { questionId: "A1", correct: false }, { questionId: "A2", correct: false },
      { questionId: "B1", correct: true }, { questionId: "B2", correct: false },
      { questionId: "C1", correct: true }, { questionId: "C2", correct: true },
    ];
    const report = buildMasteryReport(buildAdaptiveState(history, bank, config), history);

    // 最弱的排前面
    expect(report.knowledgePoints.map((p) => [p.tag, p.ability, p.classification, p.questionsAnswered, p.correctAnswered])).toEqual([
      ["KP-储蓄", 0.25, "薄弱", 2, 0],
      ["KP-投资", 0.5, "一般", 2, 1],
      ["KP-保险", 0.75, "掌握", 2, 2],
    ]);
    expect(report.weakestTopics).toEqual(["KP-储蓄"]);
    expect(report.recommendation).toContain("KP-储蓄");
    expect(report.totalQuestions).toBe(6);
    expect(report.correctCount).toBe(3);
  });

  it("只考过一题的知识点：答对也不写「掌握」，答错写「薄弱」", () => {
    const bank = [q("A1", "short_answer", 5, ["KP-储蓄"]), q("B1", "short_answer", 5, ["KP-投资"])];
    const history = [{ questionId: "A1", correct: true }, { questionId: "B1", correct: false }];
    const report = buildMasteryReport(buildAdaptiveState(history, bank, config), history);
    expect(report.knowledgePoints.map((p) => [p.tag, p.ability, p.classification])).toEqual([
      ["KP-投资", 0.33, "薄弱"],
      ["KP-储蓄", 0.67, "一般"],
    ]);
  });

  it("没有薄弱、但也没全掌握时，建议里不说「整体掌握良好」", () => {
    const bank = [q("A1", "single_choice", 5, ["KP-储蓄"]), q("B1", "single_choice", 5, ["KP-投资"]), q("B2", "single_choice", 5, ["KP-投资"])];
    const history = bank.map((b) => ({ questionId: b.id, correct: true }));
    const some = buildMasteryReport(buildAdaptiveState(history, bank, config), history);
    expect(some.recommendation).toContain("KP-储蓄");
    expect(some.recommendation).not.toContain("整体掌握情况良好");
    const allMastered = buildMasteryReport(buildAdaptiveState(history.slice(1), bank, config), history.slice(1));
    expect(allMastered.recommendation).toContain("整体掌握情况良好");
  });

  it("没标知识点的题不当成一个知识点去建议复习，也不说整体掌握良好", () => {
    const bank = [q("n1", "single_choice", 5, []), q("n2", "single_choice", 5, []), q("k1", "single_choice", 5, ["储蓄"]), q("k2", "single_choice", 5, ["储蓄"])];
    const report = (answers: Array<[string, boolean]>) => {
      const history = answers.map(([questionId, correct]) => ({ questionId, correct }));
      return buildMasteryReport(buildAdaptiveState(history, bank, config), history);
    };
    const allWrong = report([["n1", false], ["n2", false], ["k1", false], ["k2", false]]);
    expect(allWrong.weakestTopics).toEqual(["储蓄"]);
    expect(allWrong.recommendation).not.toContain("未分类");
    const onlyUntaggedWrong = report([["n1", false], ["n2", false], ["k1", true], ["k2", true]]);
    expect(onlyUntaggedWrong.weakestTopics).toEqual([]);
    expect(onlyUntaggedWrong.recommendation).toBe("有几题还没有标知识点，这部分看不出薄弱在哪，答错的题建议再看一遍。");
  });
});

describe("withCurrentTags：学生开始作答时给卷子补知识点标签", () => {
  const frozenQ = (id: string, tags: string[], extra: Record<string, unknown> = {}) => ({
    id, type: "single_choice", prompt: `题${id}`, options: [{ id: "A", text: "对" }, { id: "B", text: "错" }],
    correctOptionIds: ["A"], correctAnswer: null, points: 2, knowledgeTagIds: tags, ...extra,
  });
  const paper = (questions: ReturnType<typeof frozenQ>[]) => ({ taskName: "测验", quizQuestions: questions });

  it("卷子里标签是空的题，从现在的题目按编号补上；别的字段都是卷子原来的", () => {
    const frozen = paper([frozenQ("q1", [])]);
    const out = withCurrentTags(frozen, [frozenQ("q1", ["复利"], { points: 99, explanation: "老师后来加的解析" })]);
    expect(out.quizQuestions[0]).toEqual({ ...frozen.quizQuestions[0], knowledgeTagIds: ["复利"] });
    expect(frozen.quizQuestions[0].knowledgeTagIds).toEqual([]); // 不改原来那份
  });

  it("老师改过内容、还没同步给学生的题不补", () => {
    for (const changed of [{ prompt: "改过的题干" }, { correctOptionIds: ["B"] }, { options: [{ id: "A", text: "对" }, { id: "B", text: "不对" }] }, { type: "multiple_choice" }]) {
      const out = withCurrentTags(paper([frozenQ("q1", [])]), [frozenQ("q1", ["复利"], changed)]);
      expect(out.quizQuestions[0].knowledgeTagIds).toEqual([]);
    }
  });

  it("卷子里已经有标签的不覆盖", () => {
    const out = withCurrentTags(paper([frozenQ("q1", ["旧标签"]), frozenQ("q2", [])]), [frozenQ("q1", ["新标签"]), frozenQ("q2", ["风险"])]);
    expect(out.quizQuestions.map((x) => x.knowledgeTagIds)).toEqual([["旧标签"], ["风险"]]);
  });

  it("题被删了、标签还没打好、现在一道题都没有：留空，不报错", () => {
    const frozen = paper([frozenQ("q1", []), frozenQ("q2", [])]);
    expect(withCurrentTags(frozen, [frozenQ("q2", [])]).quizQuestions.map((x) => x.knowledgeTagIds)).toEqual([[], []]);
    expect(withCurrentTags(frozen, [])).toBe(frozen);
    expect(withCurrentTags(frozen, undefined)).toBe(frozen);
  });

  it("老师保存过任务、题目编号换了新的：内容一模一样的照样补上", () => {
    const out = withCurrentTags(paper([frozenQ("old-1", []), frozenQ("old-2", [])]), [frozenQ("new-1", ["复利"], { prompt: "题old-1" }), frozenQ("new-2", ["风险"], { prompt: "改过了" })]);
    expect(out.quizQuestions.map((x) => x.knowledgeTagIds)).toEqual([["复利"], []]);
  });

  it("旧卷子里没有标签这一项的题也能补", () => {
    const old = frozenQ("q1", []) as Record<string, unknown>;
    delete old.knowledgeTagIds;
    const out = withCurrentTags({ quizQuestions: [old as ReturnType<typeof frozenQ>] }, [frozenQ("q1", ["复利"])]);
    expect(out.quizQuestions[0].knowledgeTagIds).toEqual(["复利"]);
  });
});

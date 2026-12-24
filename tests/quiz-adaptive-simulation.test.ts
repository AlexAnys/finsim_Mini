import { describe, expect, it } from "vitest";
import {
  buildMasteryReport,
  selectNextQuestion,
  shouldStop,
  updateAbility,
  type AdaptiveQuestionBank,
  type AdaptiveQuizConfig,
  type AdaptiveState,
  type QuizQuestionType,
} from "@/lib/services/quiz-adaptive.service";

/**
 * 编很多套题库，让三种学生（全答对、全答错、随机对一半）照服务器的顺序把自适应测验做一遍，
 * 看题数和诊断结论站不站得住。随机数是固定种子，每次跑出来都一样。
 * 默认 300 套；ADAPTIVE_SIM_BANKS=2000 ADAPTIVE_SIM_PRINT=1 可以多跑并把数字打出来。
 */
const BANKS = Number(process.env.ADAPTIVE_SIM_BANKS ?? 300);

function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TYPES: QuizQuestionType[] = ["single_choice", "multiple_choice", "true_false", "short_answer"];

function makeBank(rand: () => number) {
  const int = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));
  const tagTotal = int(1, 12);
  const questionTotal = int(3, 40);
  const bank: AdaptiveQuestionBank[] = Array.from({ length: questionTotal }, (_, i) => {
    const tags = new Set<string>();
    const want = Math.min(tagTotal, int(1, 3));
    while (tags.size < want) tags.add(`知识点${int(1, tagTotal)}`);
    const roll = rand();
    return {
      id: `q${i}`,
      type: TYPES[int(0, 3)],
      // 老师填的是 1 到 5；也有没填的和旧数据里更大的
      difficulty: roll < 0.1 ? null : roll < 0.2 ? int(6, 10) : int(1, 5),
      knowledgeTagIds: [...tags],
    };
  });
  const config: AdaptiveQuizConfig = { maxQuestions: int(3, 15), startDifficulty: int(1, 5), difficultyStep: int(1, 3) };
  return { bank, config };
}

type Student = "全答对" | "全答错" | "对一半";

/** 和 quiz-attempt.service 里出题的顺序一样：先选题，答满或没题了就结束 */
function sit(bank: AdaptiveQuestionBank[], config: AdaptiveQuizConfig, student: Student, rand: () => number) {
  const state: AdaptiveState = { abilities: new Map(), answeredIds: new Set() };
  const history: Array<{ questionId: string; correct: boolean }> = [];
  for (;;) {
    const next = selectNextQuestion(state, bank, config);
    if (shouldStop(state, config) || !next) break;
    const correct = student === "全答对" ? true : student === "全答错" ? false : rand() < 0.5;
    history.push({ questionId: next.id, correct });
    state.answeredIds.add(next.id);
    updateAbility(state, next, correct, config);
  }
  return { answered: history.length, report: buildMasteryReport(state, history) };
}

function simulate(banks: number) {
  const rand = seeded(20261224);
  const students: Student[] = ["全答对", "全答错", "对一半"];
  const blank = () => ({ runs: 0, short: 0, fourOnly: 0, points: 0, 掌握: 0, 一般: 0, 薄弱: 0, mostlyMastered: 0, anyMastered: 0, mostlyWeak: 0, mismatch: 0, twoPlus: 0, twoPlusMastered: 0 });
  const stats = { 全答对: blank(), 全答错: blank(), 对一半: blank() };
  const variety = { tagTotals: new Set<number>(), tagsPerQuestion: new Set<number>(), types: new Set<string>(), bankShort: 0, bankLong: 0 };
  for (let i = 0; i < banks; i++) {
    const { bank, config } = makeBank(rand);
    const full = Math.min(config.maxQuestions, bank.length);
    variety.tagTotals.add(new Set(bank.flatMap((q) => q.knowledgeTagIds)).size);
    for (const q of bank) {
      variety.tagsPerQuestion.add(q.knowledgeTagIds!.length);
      variety.types.add(q.type);
    }
    if (bank.length < config.maxQuestions) variety.bankShort++;
    if (bank.length > config.maxQuestions) variety.bankLong++;
    for (const student of students) {
      const s = stats[student];
      const { answered, report } = sit(bank, config, student, rand);
      const points = report.knowledgePoints;
      const count = (label: string) => points.filter((p) => p.classification === label).length;
      s.runs++;
      if (answered < full) s.short++;
      if (answered < full && answered === 4) s.fourOnly++;
      s.points += points.length;
      s.掌握 += count("掌握");
      s.一般 += count("一般");
      s.薄弱 += count("薄弱");
      if (count("掌握") * 2 > points.length) s.mostlyMastered++;
      if (count("掌握") > 0) s.anyMastered++;
      if (count("薄弱") * 2 > points.length) s.mostlyWeak++;
      // 页面上的百分比和旁边的结论要对得上：不到 40% 薄弱，70% 及以上掌握
      s.mismatch += points.filter((p) => {
        const percent = Math.round(p.ability * 100);
        return p.classification !== (percent < 40 ? "薄弱" : percent < 70 ? "一般" : "掌握");
      }).length;
      const twoPlus = points.filter((p) => p.questionsAnswered >= 2);
      s.twoPlus += twoPlus.length;
      s.twoPlusMastered += twoPlus.filter((p) => p.classification === "掌握").length;
    }
  }
  return { stats, variety };
}

describe(`自适应测验模拟：${BANKS} 套题库 × 三种学生`, () => {
  const { stats, variety } = simulate(BANKS);
  if (process.env.ADAPTIVE_SIM_PRINT) {
    for (const [student, s] of Object.entries(stats)) {
      const pct = (n: number, of: number) => `${((n / of) * 100).toFixed(1)}%`;
      console.log(`${student}：${s.runs} 次；没答满 ${pct(s.short, s.runs)}（其中只答 4 题 ${pct(s.fourOnly, s.runs)}）；知识点 掌握 ${pct(s.掌握, s.points)} / 一般 ${pct(s.一般, s.points)} / 薄弱 ${pct(s.薄弱, s.points)}；多数知识点掌握的 ${pct(s.mostlyMastered, s.runs)}；有任何掌握的 ${pct(s.anyMastered, s.runs)}；多数薄弱的 ${pct(s.mostlyWeak, s.runs)}；答过 2 题以上的知识点里掌握 ${pct(s.twoPlusMastered, s.twoPlus || 1)}；百分比和结论对不上 ${s.mismatch} 个`);
    }
  }

  it("不管答得怎么样，都答满题数（题库不够就出完为止），没有人提前结束", () => {
    for (const s of Object.values(stats)) expect(s.short).toBe(0);
    // 编出来的题库各种情况都有，不是只测了一种
    expect(variety.tagTotals.size).toBeGreaterThanOrEqual(10);
    expect([...variety.tagsPerQuestion].sort()).toEqual([1, 2, 3]);
    expect(variety.types.size).toBe(TYPES.length);
    expect(variety.bankShort).toBeGreaterThan(0);
    expect(variety.bankLong).toBeGreaterThan(0);
  });

  it("全答对：多数学生的多数知识点评「掌握」，没有「薄弱」；答过 2 题以上的知识点全是「掌握」", () => {
    const s = stats.全答对;
    expect(s.mostlyMastered / s.runs).toBeGreaterThan(0.5);
    expect(s.掌握 / s.points).toBeGreaterThan(0.5);
    expect(s.薄弱).toBe(0);
    expect(s.twoPlusMastered).toBe(s.twoPlus);
  });

  it("全答错：没有一个知识点评「掌握」或「一般」，全是「薄弱」", () => {
    const s = stats.全答错;
    expect(s.掌握).toBe(0);
    expect(s.一般).toBe(0);
    expect(s.薄弱).toBe(s.points);
  });

  it("随机对一半：很少有人多数知识点评「掌握」，评「掌握」的知识点是少数", () => {
    const s = stats.对一半;
    expect(s.mostlyMastered / s.runs).toBeLessThan(0.1);
    expect(s.掌握 / s.points).toBeLessThan(0.25);
  });

  it("每个知识点的百分比和「掌握 / 一般 / 薄弱」对得上", () => {
    for (const s of Object.values(stats)) expect(s.mismatch).toBe(0);
  });
});

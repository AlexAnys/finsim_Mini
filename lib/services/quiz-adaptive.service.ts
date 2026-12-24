/**
 * Unit 8 · 真自适应测验引擎（纯规则 v1）
 *
 *  - 选题：按知识点 + 题型难度系数 + 答对答错估一个能力值，先把没考过的知识点都考到，再补最弱的
 *  - 题型权重：判断 0.3 / 单选 0.5 / 多选 0.8 / 简答 0.9
 *  - 题数：答满老师设的题数（题库不够就出完为止），不提前结束
 *  - 末尾输出"薄弱知识点报告"：每个知识点的掌握度只看这个知识点答了几题、对了几题（见 buildMasteryReport），
 *    不用选题的能力值
 *
 * 算法：纯规则引擎（贝叶斯放 Phase 4 if needed）
 */

import { questionContentKey } from "@/lib/utils/quiz-question-payload";

export type QuizQuestionType =
  | "single_choice"
  | "multiple_choice"
  | "true_false"
  | "short_answer";

export const TYPE_COEFFICIENT: Record<QuizQuestionType, number> = {
  true_false: 0.3,
  single_choice: 0.5,
  multiple_choice: 0.8,
  short_answer: 0.9,
};

/** 没有知识点标签的题都归到这里；它不是一个能去复习的知识点，建议里不点它的名 */
const UNTAGGED = "未分类";

export interface AdaptiveQuizConfig {
  maxQuestions: number;
  startDifficulty: number; // 1-10
  difficultyStep: number; // 1-3
}

export interface AdaptiveQuestionBank {
  id: string;
  type: QuizQuestionType;
  difficulty: number | null;
  /** 老师改过这次布置的题目后，卷子里会没有这一项 */
  knowledgeTagIds?: string[] | null;
}

/** 这道题算在哪几个知识点上；没有标签的归「未分类」 */
function tagsOf(question: AdaptiveQuestionBank): string[] {
  return question.knowledgeTagIds?.length ? question.knowledgeTagIds : [UNTAGGED];
}

export interface AnswerHistoryEntry {
  questionId: string;
  correct: boolean;
}

export interface KnowledgePointAbility {
  ability: number; // 0-1
  confidence: number; // 0-1
  questionsAnswered: number;
  /** 其中答对几题；掌握报告用 */
  correctAnswered: number;
}

export interface AdaptiveState {
  /** Map<knowledgePointTag, KnowledgePointAbility> */
  abilities: Map<string, KnowledgePointAbility>;
  /** 已答题目 ID 集合 */
  answeredIds: Set<string>;
}

export interface AdaptiveStateSnapshot {
  abilities: Record<string, KnowledgePointAbility>;
  answeredCount: number;
  distinctKnowledgePoints: number;
}

// ============================================
// 状态构造 / 答题更新
// ============================================

/** 从历史答题构造当前状态。无状态服务端：每次请求重算。 */
export function buildAdaptiveState(
  history: AnswerHistoryEntry[],
  questionBank: AdaptiveQuestionBank[],
  config: AdaptiveQuizConfig,
): AdaptiveState {
  const state: AdaptiveState = {
    abilities: new Map(),
    answeredIds: new Set(),
  };
  const byId = new Map(questionBank.map((q) => [q.id, q]));
  for (const entry of history) {
    const q = byId.get(entry.questionId);
    if (!q) continue;
    state.answeredIds.add(entry.questionId);
    updateAbility(state, q, entry.correct, config);
  }
  return state;
}

/**
 * 更新单题对应知识点的能力估计。
 *
 * 算法：
 *  - 初始能力 = startDifficulty / 10（默认 0.5）
 *  - diff = (typeCoef × q.difficulty) 归一化到 [0, 1]
 *  - step = difficultyStep / 10
 *  - 答对：ability += diff × step（向 1 趋近）
 *  - 答错：ability -= diff × step（向 0 趋近）
 *  - confidence = min(1, questionsAnswered × 0.25)
 */
export function updateAbility(
  state: AdaptiveState,
  question: AdaptiveQuestionBank,
  correct: boolean,
  config: AdaptiveQuizConfig,
): void {
  const typeCoef = TYPE_COEFFICIENT[question.type] ?? 0.5;
  const rawDifficulty = Math.max(1, Math.min(10, question.difficulty ?? 5));
  const diff = (typeCoef * rawDifficulty) / 10;
  const step = Math.max(0.05, Math.min(0.3, (config.difficultyStep ?? 1) / 10));
  const initialAbility = Math.max(0, Math.min(1, (config.startDifficulty ?? 5) / 10));

  for (const tag of tagsOf(question)) {
    const existing = state.abilities.get(tag);
    const prev = existing?.ability ?? initialAbility;
    const delta = diff * step;
    const next = correct
      ? Math.min(1, prev + delta)
      : Math.max(0, prev - delta);
    const questionsAnswered = (existing?.questionsAnswered ?? 0) + 1;
    state.abilities.set(tag, {
      ability: next,
      confidence: Math.min(1, questionsAnswered * 0.25),
      questionsAnswered,
      correctAnswered: (existing?.correctAnswered ?? 0) + (correct ? 1 : 0),
    });
  }
}

// ============================================
// 选题
// ============================================

/**
 * 选下一题。优先级：
 *  1. 仍未覆盖（未答过任一相关题）的知识点 → 选最匹配 startDifficulty 的
 *  2. 已覆盖但能力最弱的知识点 → 选 (能力 ± step) 区间内、题型系数加权最高的
 *  3. 兜底：题型不匹配时降级（任何 type 都接受，按 |当前能力 - 题目难度| 升序）
 */
export function selectNextQuestion(
  state: AdaptiveState,
  bank: AdaptiveQuestionBank[],
  config: AdaptiveQuizConfig,
): AdaptiveQuestionBank | null {
  const remaining = bank.filter((q) => !state.answeredIds.has(q.id));
  if (remaining.length === 0) return null;

  const seenTags = new Set(state.abilities.keys());
  const targetAbility = config.startDifficulty / 10;

  // 1. uncovered knowledge points first
  const uncovered = remaining.filter((q) => tagsOf(q).some((t) => !seenTags.has(t)));
  if (uncovered.length > 0) {
    return pickByAbility(uncovered, targetAbility, config);
  }

  // 2. weakest covered knowledge point
  const weakestEntry = Array.from(state.abilities.entries()).sort(
    (a, b) => a[1].ability - b[1].ability,
  )[0];
  if (!weakestEntry) return remaining[0];

  const [weakestTag, weakestInfo] = weakestEntry;
  const relevant = remaining.filter((q) => tagsOf(q).includes(weakestTag));
  if (relevant.length > 0) {
    return pickByAbility(relevant, weakestInfo.ability, config);
  }

  // 3. fallback: any remaining question, closest to weakest ability
  return pickByAbility(remaining, weakestInfo.ability, config);
}

function pickByAbility(
  pool: AdaptiveQuestionBank[],
  targetAbility: number,
  config: AdaptiveQuizConfig,
): AdaptiveQuestionBank {
  const step = Math.max(0.05, (config.difficultyStep ?? 1) / 10);
  const target = targetAbility;
  // score = type weight × (1 - distance to target ability)
  // type weight 高的题（多选/简答）优先于判断题
  const scored = pool.map((q) => {
    const typeCoef = TYPE_COEFFICIENT[q.type] ?? 0.5;
    const rawDiff = Math.max(1, Math.min(10, q.difficulty ?? 5)) / 10;
    const distance = Math.abs(rawDiff - target);
    // 偏好 distance ≤ 1 step；超过则线性惩罚
    const distanceScore = distance <= step ? 1 : Math.max(0, 1 - (distance - step));
    return { q, score: typeCoef * 0.7 + distanceScore * 0.3 };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0].q;
}

// ============================================
// 什么时候结束
// ============================================

/**
 * 答满老师设的题数就结束；题库先出完的由调用方按「没有下一题」结束。
 * 不因为「几个知识点都考过了」提前结束：以前答够 4 题、碰到 3 个知识点、每个考过 2 次就结束，不管会不会。
 */
export function shouldStop(
  state: AdaptiveState,
  config: AdaptiveQuizConfig,
): boolean {
  return state.answeredIds.size >= config.maxQuestions;
}

// ============================================
// 薄弱知识点报告
// ============================================

export interface MasteryReportPoint {
  tag: string;
  ability: number;
  confidence: number;
  questionsAnswered: number;
  correctAnswered: number;
  classification: "薄弱" | "一般" | "掌握";
}

export interface MasteryReport {
  totalQuestions: number;
  correctCount: number;
  knowledgePoints: MasteryReportPoint[];
  weakestTopics: string[];
  recommendation: string;
}

/**
 * 一个知识点的掌握度 =（答对题数 + 1）÷（答题数 + 2），也就是从「一半」起步、题越多越接近实际答对率。
 * 只用来定「掌握 / 一般 / 薄弱」和排先后：不到 40% 薄弱，70% 及以上掌握。页面上不写这个数，写「答对几题 / 共几题」，
 * 不然两题全对的学生会看到「掌握度 75%」。
 *  - 只答 1 题：答对 67%，写「一般」，一题说明不了已经掌握；答错 33%，写「薄弱」，提醒去看一眼，多复习没有坏处
 *  - 答 2 题：全对 75% 掌握，一对一错 50% 一般，全错 25% 薄弱
 * 选题用的能力值（ability）每题只动一点点，全对也到不了掌握线，所以报告不用它。
 */
export function masteryOf(correctAnswered: number, questionsAnswered: number): number {
  return Math.round(((correctAnswered + 1) / (questionsAnswered + 2)) * 100) / 100;
}

export function buildMasteryReport(
  state: AdaptiveState,
  history: AnswerHistoryEntry[],
): MasteryReport {
  const points: MasteryReportPoint[] = Array.from(state.abilities.entries())
    .map(([tag, info]) => {
      const ability = masteryOf(info.correctAnswered, info.questionsAnswered);
      return {
        tag,
        ability,
        confidence: Math.round(info.confidence * 100) / 100,
        questionsAnswered: info.questionsAnswered,
        correctAnswered: info.correctAnswered,
        classification: classifyAbility(ability),
      };
    })
    .sort((a, b) => a.ability - b.ability);

  const weakestTopics = points
    .filter((p) => p.classification === "薄弱" && p.tag !== UNTAGGED)
    .slice(0, 3)
    .map((p) => p.tag);

  const recommendation = buildRecommendation(points, weakestTopics);

  return {
    totalQuestions: history.length,
    correctCount: history.filter((h) => h.correct).length,
    knowledgePoints: points,
    weakestTopics,
    recommendation,
  };
}

function classifyAbility(a: number): "薄弱" | "一般" | "掌握" {
  if (a < 0.4) return "薄弱";
  if (a < 0.7) return "一般";
  return "掌握";
}

function buildRecommendation(
  points: MasteryReportPoint[],
  weakest: string[],
): string {
  if (points.length === 0) return "本次测验覆盖的知识点较少，建议继续答题以获得诊断。";
  if (weakest.length > 0) {
    return `建议优先复习：${weakest.join("、")}。这些知识点的当前掌握度偏低，可以结合课程素材针对性学习。`;
  }
  const notMastered = points.filter((p) => p.classification !== "掌握");
  if (notMastered.length === 0) return "整体掌握情况良好，可挑战更高难度的题目以巩固。";
  const unsure = notMastered.filter((p) => p.tag !== UNTAGGED).slice(0, 3).map((p) => p.tag);
  if (unsure.length === 0) return "有几题还没有标知识点，这部分看不出薄弱在哪，答错的题建议再看一遍。";
  return `没有明显薄弱的知识点。${unsure.join("、")}还看不出已经掌握（答的题少，或有对有错），建议再练几题。`;
}

// ============================================
// 学生开始作答时，给卷子补上知识点标签
// ============================================

interface TaggableQuestion {
  id: string;
  type: string;
  prompt: string;
  options?: unknown;
  correctOptionIds?: string[] | null;
  correctAnswer?: string | null;
  knowledgeTagIds?: string[] | null;
}

/**
 * 发布时冻结的卷子里，知识点标签常常还是空的（标签是 AI 在后台慢慢打的）。
 * 学生开始作答时，把现在题目上已经打好的标签补进去，只补标签，别的一律不动：
 *  - 卷子里已有标签的题不覆盖
 *  - 只有内容（题型、题干、选项、答案）和卷子里一模一样的题才补；老师改过还没同步给学生的题不补
 *  - 先按题目编号找；老师保存过任务后题目编号会换新，这时按内容找
 *  - 找不到（题被删了、标签还没打好）就留空，照旧归「未分类」，不报错
 */
export function withCurrentTags<T extends { quizQuestions: TaggableQuestion[] }>(
  frozen: T,
  current: TaggableQuestion[] | null | undefined,
): T {
  const questions = frozen.quizQuestions;
  if (!Array.isArray(questions) || !current?.length || questions === current) return frozen;
  if (questions.every((q) => q.knowledgeTagIds?.length)) return frozen;
  const tagged = current.filter((q) => q.knowledgeTagIds?.length);
  if (tagged.length === 0) return frozen;
  const byId = new Map(tagged.map((q) => [q.id, q]));
  const byContent = new Map<string, TaggableQuestion>();
  for (const q of tagged) {
    const key = questionContentKey(q);
    if (!byContent.has(key)) byContent.set(key, q);
  }
  return {
    ...frozen,
    quizQuestions: questions.map((q) => {
      if (q.knowledgeTagIds?.length) return q;
      const key = questionContentKey(q);
      const sameId = byId.get(q.id);
      const source = sameId && questionContentKey(sameId) === key ? sameId : byContent.get(key);
      return source ? { ...q, knowledgeTagIds: [...(source.knowledgeTagIds ?? [])] } : q;
    }),
  };
}

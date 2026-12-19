// 学生手机 /grades 反馈抽屉（GRADE-A）首屏要显示的内容：分数、评语、优先练习项和它的原话证据、其它维度概览。
// 只读已经下发给学生的数据；没公布的成绩只返回状态，不带分数、评语和证据。

import { evidenceSource } from "@/lib/learning/evidence-label";
import { computePercent, joinSubmissions, type GradeRow, type RawSubmissionLite } from "@/lib/utils/grades-transforms";

export interface FeedbackEvidence {
  /** 来源前缀（新教学模式带对话编号），可能为空 */
  source: string;
  text: string;
  comment: string | null;
  /** 在对话里找到这句原话时：第几轮学生发言（从 1 数）和发言时间；找不到就是 null，不猜 */
  turn: number | null;
  at: string | null;
}

export interface FeedbackDimension {
  id: string;
  name: string;
  score: number;
  maxScore: number;
  /** 得分率 0–1，满分为 0 时按 0 算 */
  ratio: number;
  comment: string | null;
  /** 只含核对通过的原话；undefined 表示这一项本来就没给引用 */
  evidence: FeedbackEvidence[] | undefined;
}

export type GradeFeedback =
  | { released: false; state: "failed" | "waiting_release" | "grading" }
  | {
      released: true;
      score: number;
      maxScore: number | null;
      percent: number | null;
      feedback: string | null;
      /** 得分率最低的一项；全部满分时为 null */
      priority: FeedbackDimension | null;
      /** 其余各项，按评分标准原顺序 */
      others: FeedbackDimension[];
      /** 测验：答对几题 / 共几题，第一道错题 */
      quiz: { correct: number; total: number; firstWrong: number | null } | null;
      /** 自适应测验诊断出的最薄弱知识点 */
      weakestTopic: string | null;
      hasTranscript: boolean;
      /** 对话条数（模拟对话；其它题型为 0） */
      messageCount: number;
    };

interface RawEvidence {
  sourceId?: string;
  role?: string;
  studentText?: string;
  comment?: string;
  unverified?: boolean;
}

interface RawRubric {
  criterionId?: string;
  score?: number;
  maxScore?: number;
  comment?: string;
  evidence?: RawEvidence[];
}

interface RawQuiz {
  score?: number;
  maxScore?: number;
  correct?: boolean;
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

const squash = (t: string) => t.replace(/\s+/g, "");

/** 原话出自学生第几轮发言：按学生消息顺序找第一条包含这句原话的；找不到返回 null */
export function locateEvidence(
  transcript: GradeRow["transcript"],
  text: string,
): { turn: number; at: string | null } | null {
  const needle = squash(text);
  if (!needle || !transcript) return null;
  let turn = 0;
  for (const m of transcript) {
    if (m.role !== "student") continue;
    turn++;
    if (squash(m.text).includes(needle)) return { turn, at: m.timestamp ?? null };
  }
  return null;
}

export function isGradeReleased(row: Pick<GradeRow, "analysisStatus" | "score">): boolean {
  return row.analysisStatus === "released" && row.score !== null;
}

export function buildGradeFeedback(row: GradeRow): GradeFeedback {
  if (!isGradeReleased(row)) {
    if (row.status === "failed") return { released: false, state: "failed" };
    return { released: false, state: row.analysisStatus === "analyzed_unreleased" ? "waiting_release" : "grading" };
  }
  const evaluation = (row.evaluation ?? {}) as { feedback?: unknown; rubricBreakdown?: unknown; quizBreakdown?: unknown; adaptiveMasteryReport?: { weakestTopics?: unknown } | null };
  const names = new Map((row.scoringCriteria ?? []).filter((c) => c?.id && c?.name).map((c) => [c.id, c.name]));

  const dims: FeedbackDimension[] = (Array.isArray(evaluation.rubricBreakdown) ? (evaluation.rubricBreakdown as RawRubric[]) : [])
    .filter((r) => r && isNum(r.score) && isNum(r.maxScore))
    .map((r, i) => {
      const id = r.criterionId ?? `c${i}`;
      const score = r.score as number;
      const maxScore = r.maxScore as number;
      return {
        id,
        name: names.get(id) ?? r.criterionId ?? `第 ${i + 1} 项`,
        score,
        maxScore,
        ratio: maxScore > 0 ? score / maxScore : 0,
        comment: typeof r.comment === "string" && r.comment.trim() ? r.comment : null,
        evidence: Array.isArray(r.evidence)
          ? r.evidence
              .filter((ev) => ev && ev.unverified !== true && typeof ev.studentText === "string" && ev.studentText.trim())
              .map((ev) => {
                const text = ev.studentText as string;
                const found = ev.role === "ai" || ev.role === "assets" ? null : locateEvidence(row.transcript, text);
                return { source: evidenceSource(ev).trim(), text, comment: ev.comment?.trim() ? ev.comment : null, turn: found?.turn ?? null, at: found?.at ?? null };
              })
          : undefined,
      };
    });

  let priority: FeedbackDimension | null = null;
  for (const d of dims) if (d.ratio < 1 && (!priority || d.ratio < priority.ratio)) priority = d;
  const others = dims.filter((d) => d !== priority);

  const quizRows = Array.isArray(evaluation.quizBreakdown) ? (evaluation.quizBreakdown as RawQuiz[]).filter((q) => q && isNum(q.score) && isNum(q.maxScore)) : [];
  const correctOf = (q: RawQuiz) => q.correct === true || q.score === q.maxScore;
  const firstWrongIndex = quizRows.findIndex((q) => !correctOf(q));
  const quiz = quizRows.length > 0
    ? { correct: quizRows.filter(correctOf).length, total: quizRows.length, firstWrong: firstWrongIndex >= 0 ? firstWrongIndex + 1 : null }
    : null;
  const topics = evaluation.adaptiveMasteryReport?.weakestTopics;
  const weakestTopic = Array.isArray(topics) && typeof topics[0] === "string" ? topics[0] : null;

  return {
    released: true,
    score: row.score as number,
    maxScore: row.maxScore,
    percent: computePercent(row.score, row.maxScore),
    feedback: typeof evaluation.feedback === "string" && evaluation.feedback.trim() ? evaluation.feedback : null,
    priority,
    others,
    quiz,
    weakestTopic,
    hasTranscript: row.taskType === "simulation" && (row.transcript?.length ?? 0) > 0,
    messageCount: row.taskType === "simulation" ? row.transcript?.length ?? 0 : 0,
  };
}

/**
 * 「较上次同类」标记：列表和抽屉同一口径——已公布、有分数、有评价才显示，否则不显示。
 * trendMap 是 buildTrendMap 算出的每份提交的得分率变化。
 */
export function gradeTrendDelta(
  row: Pick<GradeRow, "id" | "analysisStatus" | "score" | "evaluation">,
  trendMap: Record<string, number | null>,
): number | null {
  if (row.analysisStatus !== "released" || row.score === null || !row.evaluation) return null;
  return trendMap[row.id] ?? null;
}

/**
 * 打开抽屉时核对到的这一份最新状态（学生端读单份提交的接口返回）：只换成绩相关的字段
 * （状态、分数、评价、批改和公布时间），课程、任务名、评分维度名仍用列表里那份，列表摘要随之刷新。
 * 老师撤回后接口不再下发分数和评价，这里也就跟着清掉。
 */
export function refreshGradeRow(row: GradeRow, fresh: RawSubmissionLite): GradeRow {
  const [next] = joinSubmissions([fresh], []);
  if (!next || next.id !== row.id) return row;
  return {
    ...row,
    status: next.status,
    score: next.score,
    maxScore: next.maxScore,
    evaluation: next.evaluation,
    gradedAt: next.gradedAt,
    releasedAt: next.releasedAt,
    analysisStatus: next.analysisStatus,
    transcript: next.transcript ?? row.transcript,
  };
}

/** 打开抽屉时那一份的核对状态：发起后、最新有效响应到达前是 checking；没核对成（503、离线等）是 failed。 */
export type GradeCheckState = "checking" | "failed";

/**
 * 核对中或没核对成的那一份：列表、桌面详情和摘要（均分、各题型、较上次）都不能再用页面加载时的旧成绩，
 * 一律按「还没有可看的成绩」处理——去掉分数、评价、批改和公布时间；课程、任务名、学生自己的对话保留。
 * 也不拿它当别的成绩「较上次」的比较对象，免得从相邻那条的变化量反推出旧分数。
 */
export function maskUncheckedRow(row: GradeRow): GradeRow {
  return { ...row, score: null, evaluation: null, gradedAt: null, releasedAt: null, analysisStatus: "pending" };
}

/** 按答卷 ID 把核对中或没核对成的那几份换成 maskUncheckedRow 的样子，其余原样（没有待核实的直接返回原数组）。 */
export function applyGradeChecks(rows: GradeRow[], checks: Readonly<Record<string, GradeCheckState>>): GradeRow[] {
  if (Object.keys(checks).length === 0) return rows;
  return rows.map((r) => (checks[r.id] ? maskUncheckedRow(r) : r));
}

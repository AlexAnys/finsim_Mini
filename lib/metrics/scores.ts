/**
 * 指标层：成绩和完成情况的指标只在这里定义一次（体检 F3）。
 *
 * 页面、服务端汇总、给 AI 的统计都从这里取，各处只负责显示时怎么取整。
 * tests/metrics-reconciliation.test.ts 把同一批成绩喂给每个用到这些指标的地方，结果必须一致。
 * 说明见 agent_docs/metrics.md。
 *
 * 口径：
 * - 得分率 = 得分 ÷ 满分 × 100，不取整。缺分、不是数字、满分不是正数、负分或超过满分的成绩无效，不计入任何统计。
 * - 一个任务的成绩按人算：每个学生取最近一次已批改、分数有效的提交（同一人交多次只算最后一次）。
 * - 低分：得分率低于 60%；及格：不低于 60%。
 * - 完成率按人：交过的人数 ÷ 应交人数。
 * - 学生自己的平均得分：所有已公布成绩逐份算得分率再平均（这是学生的历史，不只取最后一次）。
 */

export const LOW_SCORE_PERCENT = 60;

export type NumericLike = number | string | { toString(): string } | null | undefined;

function toNumber(value: NumericLike): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value.toString());
  return Number.isFinite(n) ? n : null;
}

/** 得分率（百分制，不取整）；无效成绩为 null */
export function scorePercent(score: NumericLike, maxScore: NumericLike): number | null {
  const s = toNumber(score);
  const m = toNumber(maxScore);
  if (s === null || m === null || m <= 0 || s < 0 || s > m) return null;
  return (s / m) * 100;
}

export function isLowPercent(percent: number): boolean {
  return percent < LOW_SCORE_PERCENT;
}

/** 显示时取整：digits 位小数 */
export function roundTo(value: number, digits = 0): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** 平均得分率：有效成绩逐份算得分率再平均；没有有效成绩为 null */
export function averagePercent(items: ReadonlyArray<{ score: NumericLike; maxScore: NumericLike }>): number | null {
  return mean(items.map((i) => scorePercent(i.score, i.maxScore)).filter((p): p is number => p !== null));
}

export interface ScoredSubmission {
  studentId: string | null | undefined;
  status: string;
  score: NumericLike;
  maxScore: NumericLike;
  submittedAt?: Date | string | null;
}

function timeOf(value: Date | string | null | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const t = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY;
}

/** 每个学生最近一次已批改、分数有效的提交（按提交时间；时间相同取列表里靠后的） */
export function latestGradedPerStudent<T extends ScoredSubmission>(submissions: ReadonlyArray<T>): T[] {
  const latest = new Map<string, { row: T; at: number }>();
  for (const row of submissions) {
    if (!row.studentId || row.status !== "graded" || scorePercent(row.score, row.maxScore) === null) continue;
    const at = timeOf(row.submittedAt);
    const prev = latest.get(row.studentId);
    if (!prev || at >= prev.at) latest.set(row.studentId, { row, at });
  }
  return [...latest.values()].map((v) => v.row);
}

export interface TaskScoreStats {
  /** 有有效成绩的学生数（每人只算一次） */
  gradedStudents: number;
  /** 百分制均分，不取整 */
  avgPercent: number | null;
  medianPercent: number | null;
  /** 这些学生的满分都一样时的原始分均分、中位数和满分（体检 D6：单个任务写「原始分/满分」） */
  avgRaw: number | null;
  medianRaw: number | null;
  maxScore: number | null;
  /** 及格率 0–1（得分率不低于 60%） */
  passRate: number | null;
  /** 得分率低于 60% 的学生数 */
  lowScoreStudents: number;
  /** 已批改但分数无效（缺分、超过满分等）的份数，不计入以上任何数字 */
  invalidCount: number;
}

/** 一个任务的成绩统计：按人，每人取最近一次已批改的有效成绩 */
export function taskScoreStats(submissions: ReadonlyArray<ScoredSubmission>): TaskScoreStats {
  const latest = latestGradedPerStudent(submissions);
  const percents = latest.map((r) => scorePercent(r.score, r.maxScore) as number);
  const maxes = new Set(latest.map((r) => toNumber(r.maxScore) as number));
  const sameMax = maxes.size === 1 ? [...maxes][0] : null;
  const raws = sameMax === null ? [] : latest.map((r) => toNumber(r.score) as number);
  return {
    gradedStudents: latest.length,
    avgPercent: mean(percents),
    medianPercent: median(percents),
    avgRaw: sameMax === null ? null : mean(raws),
    medianRaw: sameMax === null ? null : median(raws),
    maxScore: sameMax,
    passRate: percents.length ? percents.filter((p) => !isLowPercent(p)).length / percents.length : null,
    lowScoreStudents: percents.filter(isLowPercent).length,
    invalidCount: submissions.filter((r) => r.status === "graded" && scorePercent(r.score, r.maxScore) === null).length,
  };
}

/** 完成率（按人，0–1）：交过的人数 ÷ 应交人数；不知道应交人数时为 null */
export function completionRate(submittedStudents: number, assignedStudents: number | null | undefined): number | null {
  if (!assignedStudents || assignedStudents <= 0) return null;
  return Math.min(1, submittedStudents / assignedStudents);
}

/** 交过的人数：同一人交多次算一人 */
export function submittedStudentCount(submissions: ReadonlyArray<{ studentId?: string | null }>): number {
  return new Set(submissions.map((s) => s.studentId).filter(Boolean)).size;
}

/** 分数分布的 6 档（按得分率） */
export const SCORE_BANDS = [
  { label: "<40", min: 0, max: 40 },
  { label: "40-55", min: 40, max: 55 },
  { label: "55-70", min: 55, max: 70 },
  { label: "70-80", min: 70, max: 80 },
  { label: "80-90", min: 80, max: 90 },
  { label: "90+", min: 90, max: 101 },
] as const;

export function scoreBandIndex(percent: number): number {
  return SCORE_BANDS.findIndex((b) => percent >= b.min && percent < b.max);
}

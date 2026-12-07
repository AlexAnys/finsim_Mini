import type { NormalizedSubmission } from "./submissions-utils";
import { SCORE_BANDS, latestGradedPerStudent, roundTo, scoreBandIndex, scorePercent, taskScoreStats } from "@/lib/metrics/scores";

export interface AnalyticsKPIs {
  /** 均分、中位数：满分都一样时是原始分（unit = "raw"），否则是得分率（unit = "percent"） */
  avgScore: number | null;
  medianScore: number | null;
  unit: "raw" | "percent";
  maxScore: number | null;
  passRate: number | null;
  avgDurationSeconds: number | null;
  /** 有有效成绩的学生人数：每人只算最近一次已批改的成绩（lib/metrics/scores.ts） */
  gradedCount: number;
}

export interface HistogramBucket {
  label: string;
  min: number;
  max: number;
  count: number;
  /** 落在这一档的提交（原「教学洞察」页可点开看每档有谁） */
  students: Array<{ submissionId: string; name: string; score: number; maxScore: number | null }>;
}

export interface ScatterPoint {
  submissionId: string;
  studentName: string;
  durationMinutes: number;
  score: number;
}

/** 一个任务的成绩按人算：每个学生最近一次已批改、分数有效的提交（同一人交多次只算最后一次） */
export function computeKPIs(rows: NormalizedSubmission[]): AnalyticsKPIs {
  const graded = latestGradedPerStudent(rows);
  const stats = taskScoreStats(rows);
  const raw = stats.avgRaw !== null;
  const round1 = (v: number | null) => (v === null ? null : roundTo(v, 1));

  const durations = graded
    .map((r) => r.durationSeconds)
    .filter((v): v is number => v != null && isFinite(v) && v > 0);
  const avgDurationSeconds =
    durations.length > 0
      ? Math.round(durations.reduce((s, d) => s + d, 0) / durations.length)
      : null;

  return {
    avgScore: round1(raw ? stats.avgRaw : stats.avgPercent),
    medianScore: round1(raw ? stats.medianRaw : stats.medianPercent),
    unit: raw ? "raw" : "percent",
    maxScore: stats.maxScore,
    passRate: stats.passRate,
    avgDurationSeconds,
    gradedCount: stats.gradedStudents,
  };
}

/** 按得分率分 6 档（SCORE_BANDS），每人一份：最近一次已批改的有效成绩，与均分同一批人 */
export function buildHistogram(
  rows: NormalizedSubmission[]
): HistogramBucket[] {
  const buckets: HistogramBucket[] = SCORE_BANDS.map((b) => ({ ...b, count: 0, students: [] }));
  for (const r of latestGradedPerStudent(rows)) {
    const idx = scoreBandIndex(scorePercent(r.score, r.maxScore)!);
    if (idx >= 0) {
      buckets[idx].count++;
      buckets[idx].students.push({ submissionId: r.id, name: r.studentName, score: r.score!, maxScore: r.maxScore });
    }
  }
  return buckets;
}

/**
 * Returns scatter points (durationMinutes, normalizedScore) for graded rows
 * that have a usable durationSeconds. Quiz rows typically have duration; for
 * simulation/subjective we fall back to (gradedAt - submittedAt) but we don't
 * synthesize timings — caller filters those out.
 */
export function buildScatter(
  rows: NormalizedSubmission[]
): ScatterPoint[] {
  return rows.flatMap((r) => {
    const percent = r.status === "graded" ? scorePercent(r.score, r.maxScore) : null;
    if (percent === null || r.durationSeconds == null || r.durationSeconds <= 0) return [];
    return [{
      submissionId: r.id,
      studentName: r.studentName,
      durationMinutes: roundTo(r.durationSeconds / 60, 1),
      score: roundTo(percent, 1),
    }];
  });
}

export function formatMinutes(seconds: number | null): string {
  if (seconds == null) return "—";
  const m = Math.round(seconds / 60);
  return `${m}'`;
}

export function formatRate(r: number | null): string {
  if (r == null) return "—";
  return `${Math.round(r * 100)}%`;
}

export function formatScore(n: number | null): string {
  if (n == null) return "—";
  return n.toString();
}

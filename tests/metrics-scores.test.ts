import { describe, expect, it } from "vitest";
import {
  LOW_SCORE_PERCENT,
  SCORE_BANDS,
  averagePercent,
  completionRate,
  isLowPercent,
  latestGradedPerStudent,
  roundTo,
  scoreBandIndex,
  scorePercent,
  submittedStudentCount,
  taskScoreStats,
} from "@/lib/metrics/scores";

const sub = (studentId: string, score: number | null, maxScore: number | null, minute: number, status = "graded") => ({
  studentId,
  status,
  score,
  maxScore,
  submittedAt: new Date(Date.UTC(2026, 11, 1, 8, minute)),
});

describe("scorePercent", () => {
  it("is score ÷ max × 100, unrounded, accepting numeric strings and Decimal-like values", () => {
    expect(scorePercent(2, 3)).toBeCloseTo(66.6667, 3);
    expect(scorePercent("8", "10")).toBe(80);
    expect(scorePercent({ toString: () => "7.5" }, 10)).toBe(75);
    expect(scorePercent(0, 9)).toBe(0);
    expect(scorePercent(9, 9)).toBe(100);
  });

  it("treats missing, non-numeric, non-positive max, negative and over-max scores as invalid", () => {
    for (const [s, m] of [[null, 10], [5, null], [undefined, 10], ["", 10], ["abc", 10], [5, 0], [5, -1], [-1, 10], [11, 10], [Number.NaN, 10]] as const) {
      expect(scorePercent(s, m), `${String(s)}/${String(m)}`).toBeNull();
    }
  });
});

describe("thresholds and rounding", () => {
  it("low score is strictly below 60%", () => {
    expect(LOW_SCORE_PERCENT).toBe(60);
    expect(isLowPercent(59.99)).toBe(true);
    expect(isLowPercent(60)).toBe(false);
  });

  it("rounds half up at the requested digits", () => {
    expect(roundTo(3.75, 1)).toBe(3.8);
    expect(roundTo(66.666, 0)).toBe(67);
    expect(roundTo(66.666, 2)).toBe(66.67);
  });

  it("averagePercent averages valid percents without rounding each one, skipping invalid rows", () => {
    expect(averagePercent([{ score: 2, maxScore: 3 }, { score: 2, maxScore: 3 }, { score: 1, maxScore: 2 }])).toBeCloseTo(61.111, 2);
    expect(averagePercent([{ score: 8, maxScore: 10 }, { score: 12, maxScore: 10 }, { score: null, maxScore: 10 }])).toBe(80);
    expect(averagePercent([])).toBeNull();
  });
});

describe("latestGradedPerStudent", () => {
  it("keeps each student's most recent graded valid attempt", () => {
    const rows = [
      sub("a", 50, 100, 1),
      sub("a", 90, 100, 3),
      sub("a", 70, 100, 2),
      sub("b", 40, 100, 1),
      sub("b", 120, 100, 5), // invalid → previous valid one counts
      sub("c", null, null, 4, "submitted"),
      sub("d", 30, 100, 6, "grading"),
    ];
    const latest = latestGradedPerStudent(rows);
    expect(latest.map((r) => [r.studentId, r.score])).toEqual([["a", 90], ["b", 40]]);
  });

  it("breaks ties on submittedAt by list order and accepts ISO strings", () => {
    const at = "2026-12-01T08:00:00.000Z";
    const latest = latestGradedPerStudent([
      { studentId: "a", status: "graded", score: 1, maxScore: 2, submittedAt: at },
      { studentId: "a", status: "graded", score: 2, maxScore: 2, submittedAt: at },
    ]);
    expect(latest[0].score).toBe(2);
  });
});

describe("taskScoreStats", () => {
  it("counts each student once with their latest attempt", () => {
    const stats = taskScoreStats([
      sub("a", 3, 9, 1),
      sub("b", 4, 9, 1),
      sub("c", 3, 9, 1),
      sub("d", 2, 9, 1),
      sub("d", 5, 9, 2),
      sub("e", 10, 9, 1),
    ]);
    expect(stats.gradedStudents).toBe(4);
    expect(stats.avgRaw).toBe(3.75);
    expect(stats.maxScore).toBe(9);
    expect(stats.avgPercent).toBeCloseTo((3.75 / 9) * 100, 6);
    expect(stats.medianRaw).toBe(3.5);
    expect(stats.lowScoreStudents).toBe(4);
    expect(stats.passRate).toBe(0);
    expect(stats.invalidCount).toBe(1);
  });

  it("has no raw average when students were graded out of different maxima", () => {
    const stats = taskScoreStats([sub("a", 8, 10, 1), sub("b", 15, 20, 1)]);
    expect(stats.avgRaw).toBeNull();
    expect(stats.maxScore).toBeNull();
    expect(stats.avgPercent).toBe(77.5);
    expect(stats.passRate).toBe(1);
  });

  it("is empty when nothing is graded", () => {
    expect(taskScoreStats([sub("a", null, null, 1, "submitted")])).toEqual({
      gradedStudents: 0, avgPercent: null, medianPercent: null, avgRaw: null, medianRaw: null,
      maxScore: null, passRate: null, lowScoreStudents: 0, invalidCount: 0,
    });
  });
});

describe("completion and bands", () => {
  it("completion is per person and capped at 100%", () => {
    expect(submittedStudentCount([{ studentId: "a" }, { studentId: "a" }, { studentId: "b" }, { studentId: null }])).toBe(2);
    expect(completionRate(2, 4)).toBe(0.5);
    expect(completionRate(5, 4)).toBe(1);
    expect(completionRate(2, 0)).toBeNull();
    expect(completionRate(2, null)).toBeNull();
  });

  it("puts every valid percent in exactly one of six bands", () => {
    expect(SCORE_BANDS.map((b) => b.label)).toEqual(["<40", "40-55", "55-70", "70-80", "80-90", "90+"]);
    expect([0, 39.9, 40, 59.9, 70, 89.99, 90, 100].map(scoreBandIndex)).toEqual([0, 0, 1, 2, 3, 4, 5, 5]);
  });
});

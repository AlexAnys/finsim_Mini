/**
 * 对账（体检 F3）：同一批成绩喂给每个显示成绩指标的地方，数字必须和指标层（lib/metrics/scores.ts）一致。
 * 新增一个算均分、低分、及格率或分数分布的地方，就在这里加一段；口径改了只改指标层，这里会告诉你哪些地方跟着变了。
 *
 * 一个任务、满分 100、4 名学生：
 *   A 先交 50 又交 90（只算最后一次 90）；B 70；C 先 40、后一份 120 分（超过满分，无效，仍算 40）；D 交了还没批。
 *   → 3 人有成绩，均分 66.67%（原始分 66.7/100），低于 60% 的 1 人（C），及格率 2/3，1 份无效成绩。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureUsers, mockAuthResult } from "./_fixtures/users";

vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/auth/resource-access", () => ({ assertTaskInstanceReadableTeacherOnly: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({
  prisma: { submission: { findMany: vi.fn() }, taskInstance: { findUnique: vi.fn() } },
}));

const { requireRole } = await import("@/lib/auth/guards");
const { prisma } = await import("@/lib/db/prisma");
const metrics = await import("@/lib/metrics/scores");
const { computeLiveAnalytics } = await import("@/lib/services/dashboard.service");
const { buildWeakInstances } = await import("@/lib/utils/teacher-dashboard-transforms");
const { computeKPIs, buildHistogram } = await import("@/components/instance-detail/analytics-utils");
const { summarizeInstanceScores, buildStudentRanking } = await import("@/components/course/course-analytics-tab");
const { buildStudentInstanceAttempts } = await import("@/lib/services/analytics-v2.service");
const { averagePercent: studentAverage, buildHeaderStats } = await import("@/lib/utils/grades-transforms");
const { GET: insightsGET } = await import("@/app/api/lms/task-instances/[id]/insights/route");
const { summarizeTaskOutcomes } = await import("@/lib/services/usage-report.service");

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 8, minute));
const SUBMISSIONS = [
  { id: "a1", studentId: "A", name: "甲", status: "graded", score: 50, maxScore: 100, submittedAt: at(1) },
  { id: "a2", studentId: "A", name: "甲", status: "graded", score: 90, maxScore: 100, submittedAt: at(5) },
  { id: "b1", studentId: "B", name: "乙", status: "graded", score: 70, maxScore: 100, submittedAt: at(2) },
  { id: "c1", studentId: "C", name: "丙", status: "graded", score: 40, maxScore: 100, submittedAt: at(3) },
  { id: "c2", studentId: "C", name: "丙", status: "graded", score: 120, maxScore: 100, submittedAt: at(6) },
  { id: "d1", studentId: "D", name: "丁", status: "submitted", score: null, maxScore: null, submittedAt: at(4) },
];

const truth = metrics.taskScoreStats(SUBMISSIONS);
const mk = (fn: unknown) => fn as ReturnType<typeof vi.fn>;

beforeEach(() => vi.clearAllMocks());

describe("metrics layer on the shared batch", () => {
  it("is the truth every page is compared with", () => {
    expect(truth.gradedStudents).toBe(3);
    expect(truth.avgPercent).toBeCloseTo(200 / 3, 6);
    expect(truth.avgRaw).toBeCloseTo(200 / 3, 6);
    expect(truth.maxScore).toBe(100);
    expect(truth.lowScoreStudents).toBe(1);
    expect(truth.passRate).toBeCloseTo(2 / 3, 6);
    expect(truth.invalidCount).toBe(1);
  });
});

describe("teacher dashboard (task list, weak tasks)", () => {
  it("shows the task's average, raw average, graded students and low scorers", async () => {
    mk(prisma.submission.findMany).mockResolvedValue(
      SUBMISSIONS.filter((s) => s.status === "graded").map((s) => ({ ...s, taskInstanceId: "ti" })),
    );
    const live = (await computeLiveAnalytics(["ti"])).get("ti")!;
    expect(live.avgScore).toBe(metrics.roundTo(truth.avgPercent!, 2));
    expect(live.avgRaw).toBe(metrics.roundTo(truth.avgRaw!, 1));
    expect(live.maxScore).toBe(truth.maxScore);
    expect(live.submissionCount).toBe(truth.gradedStudents);
    expect(live.lowScoreStudentCount).toBe(truth.lowScoreStudents);

    // 均分 66.67% 不低于 60%，不算薄弱任务
    const weak = buildWeakInstances([{ id: "ti", status: "published", title: "t", task: { taskName: "t" }, analytics: live }]);
    expect(weak).toHaveLength(0);
  });
});

describe("task detail「数据分析」", () => {
  const rows = SUBMISSIONS.map((s) => ({
    id: s.id, studentId: s.studentId, studentName: s.name, status: s.status as "graded", score: s.score, maxScore: s.maxScore,
    aiScore: s.score, submittedAt: s.submittedAt.toISOString(), gradedAt: null, durationSeconds: null, taskType: "subjective" as const,
    evaluation: null, attachments: [], releasedAt: null, analysisStatus: "analyzed_unreleased" as const,
  }));

  it("KPI cards match", () => {
    const kpi = computeKPIs(rows);
    expect(kpi.gradedCount).toBe(truth.gradedStudents);
    expect(kpi.unit).toBe("raw");
    expect(kpi.avgScore).toBe(metrics.roundTo(truth.avgRaw!, 1));
    expect(kpi.maxScore).toBe(truth.maxScore);
    expect(kpi.passRate).toBeCloseTo(truth.passRate!, 6);
  });

  it("the distribution covers the same students", () => {
    const histogram = buildHistogram(rows);
    expect(histogram.reduce((n, b) => n + b.count, 0)).toBe(truth.gradedStudents);
    expect(histogram.slice(0, 3).reduce((n, b) => n + b.count, 0)).toBe(truth.lowScoreStudents); // <40, 40-55, 55-70 → only C (40)
  });
});

describe("course「数据分析」tab", () => {
  const subs = SUBMISSIONS.map((s) => ({
    student: { id: s.studentId, name: s.name }, status: s.status, score: s.score, maxScore: s.maxScore, submittedAt: s.submittedAt.toISOString(),
  }));

  it("task row matches", () => {
    const summary = summarizeInstanceScores(subs);
    expect(Math.round(summary.avgScore)).toBe(Math.round(truth.avgPercent!));
    expect(summary.avgRaw).toBe(metrics.roundTo(truth.avgRaw!, 1));
    expect(summary.validScoreCount).toBe(truth.gradedStudents);
    expect(summary.abnormalCount).toBe(truth.invalidCount);
    expect(summary.submittedStudents).toBe(4);
  });

  it("student ranking uses each student's counted grade", () => {
    const ranking = buildStudentRanking([{ subs }]);
    expect(ranking.map((r) => [r.studentId, r.avgScore])).toEqual([["A", 90], ["B", 70], ["C", 40]]);
    const mean = ranking.reduce((n, r) => n + r.avgScore, 0) / ranking.length;
    expect(mean).toBeCloseTo(truth.avgPercent!, 6);
  });

  it("expanded task (insights endpoint) shows the same people in the distribution", async () => {
    mk(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.teacher1));
    mk(prisma.taskInstance.findUnique).mockResolvedValue({
      id: "ti", title: "t", taskType: "subjective", status: "published", taskSnapshot: null,
      task: { taskType: "subjective", scoringCriteria: [], quizQuestions: [] }, class: { id: "c", name: "A 班" },
    });
    mk(prisma.submission.findMany).mockResolvedValue(SUBMISSIONS.map((s) => ({
      ...s, student: { id: s.studentId, name: s.name, email: "x" }, gradedAt: null,
      simulationSubmission: null, quizSubmission: null, subjectiveSubmission: null,
    })));
    const res = await insightsGET(new Request("http://x") as never, { params: Promise.resolve({ id: "ti" }) });
    const { data } = await res.json();
    expect(data.stats.gradedCount).toBe(truth.gradedStudents);
    expect(data.stats.avgScore).toBe(metrics.roundTo(truth.avgRaw!, 1));
    expect(data.distribution.map((b: { range: string }) => b.range)).toEqual(metrics.SCORE_BANDS.map((b) => b.label));
    expect(data.distribution.reduce((n: number, b: { count: number }) => n + b.count, 0)).toBe(truth.gradedStudents);
  });

  it("发布后才加的维度还没有人批过：是没有数据，不是 0 分，也不排进薄弱维度", async () => {
    mk(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.teacher1));
    const scoringCriteria = [{ id: "c1", name: "沟通", maxPoints: 10 }, { id: "c2", name: "新加的", maxPoints: 10 }];
    mk(prisma.taskInstance.findUnique).mockResolvedValue({
      id: "ti", title: "t", taskType: "subjective", status: "published", taskSnapshot: null,
      task: { taskType: "subjective", scoringCriteria, quizQuestions: [] }, class: { id: "c", name: "A 班" },
    });
    mk(prisma.submission.findMany).mockResolvedValue([{
      ...SUBMISSIONS[2], student: { id: "B", name: "乙", email: "x" }, gradedAt: null, taskSnapshot: null, simulationSubmission: null, quizSubmission: null,
      subjectiveSubmission: { evaluation: { rubricBreakdown: [{ criterionId: "c1", score: 7, maxScore: 10 }] } },
    }]);
    const res = await insightsGET(new Request("http://x") as never, { params: Promise.resolve({ id: "ti" }) });
    const { data } = await res.json();
    expect(data.criteriaStats.map((c: { avgScore: number | null }) => c.avgScore)).toEqual([7, null]);
    expect(data.weaknessByDimension.map((c: { criterionId: string }) => c.criterionId)).toEqual(["c1"]);
  });
});

describe("数据洞察 (analytics-v2)", () => {
  it("picks the same grade per student", () => {
    const attempts = buildStudentInstanceAttempts(SUBMISSIONS, "latest");
    const selected = attempts.map((a) => a.selectedScore).filter((v): v is number => v !== null);
    expect(selected).toHaveLength(truth.gradedStudents);
    expect(selected.reduce((a, b) => a + b, 0) / selected.length).toBeCloseTo(truth.avgPercent!, 6);
    expect(selected.filter(metrics.isLowPercent)).toHaveLength(truth.lowScoreStudents);
  });
});

describe("student's own average (grades page, course page, dashboard)", () => {
  it("averages every released grade and rounds only at the end, skipping invalid ones", () => {
    const released = [{ score: 2, maxScore: 3 }, { score: 2, maxScore: 3 }, { score: 1, maxScore: 2 }, { score: 12, maxScore: 10 }];
    // 66.67, 66.67, 50 → 61.1 → 61（以前逐份取整 67+67+50 再平均是 61.3，无效的那份还会按 0 拉低到 46）
    expect(studentAverage(released)).toBe(Math.round(metrics.averagePercent(released)!));
    expect(studentAverage(released)).toBe(61);
    const header = buildHeaderStats(released.map((r, i) => ({
      id: String(i), taskName: "t", taskType: "quiz", courseName: null, courseId: null, score: r.score, maxScore: r.maxScore,
      submittedAt: at(i).toISOString(), analysisStatus: "released",
    }) as never));
    expect(header.avgPercent).toBe(61);
  });
});

describe("feature review usage report (task outcomes)", () => {
  it("pools the same latest graded scores per student", () => {
    const [row] = summarizeTaskOutcomes(
      SUBMISSIONS.map((s) => ({ ...s, taskType: "quiz", taskId: "t", taskInstanceId: "ti", releasedAt: null, reviewReason: null })),
    );
    expect(row.gradedStudents).toBe(truth.gradedStudents);
    expect(row.avgPercent).toBeCloseTo(truth.avgPercent!, 6);
    expect(row.lowScoreStudents).toBe(truth.lowScoreStudents);
    expect(row.students).toBe(4);
  });

  it("failed grading never counts as a score; only students left without one are counted", () => {
    const withFailures = [
      ...SUBMISSIONS,
      { id: "a3", studentId: "A", name: "甲", status: "failed", score: 0, maxScore: 100, submittedAt: at(7) },
      { id: "e1", studentId: "E", name: "戊", status: "failed", score: 0, maxScore: 100, submittedAt: at(8) },
    ];
    const [row] = summarizeTaskOutcomes(
      withFailures.map((s) => ({ ...s, taskType: "quiz", taskId: "t", taskInstanceId: "ti", releasedAt: null, reviewReason: null })),
    );
    expect(row.gradedStudents).toBe(truth.gradedStudents);
    expect(row.avgPercent).toBeCloseTo(truth.avgPercent!, 6);
    expect(row.lowScoreStudents).toBe(truth.lowScoreStudents);
    expect(row.failed).toBe(2);
    expect(row.failedWithoutScore).toBe(1);
  });
});

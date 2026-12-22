import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock, shown, recordFailure } = vi.hoisted(() => ({
  prismaMock: { $queryRaw: vi.fn(), submission: { findMany: vi.fn(), count: vi.fn() }, usageEvent: { findMany: vi.fn() }, user: { findMany: vi.fn() }, course: { findMany: vi.fn() } },
  shown: { computeLiveAnalytics: vi.fn(), countSubmittedStudents: vi.fn(), getStudentDashboard: vi.fn(), getAnalyticsV2Diagnosis: vi.fn() },
  recordFailure: vi.fn(),
}));
vi.mock("@/lib/db/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/services/dashboard.service", () => shown);
vi.mock("@/lib/services/analytics-v2.service", () => ({ getAnalyticsV2Diagnosis: shown.getAnalyticsV2Diagnosis }));
vi.mock("@/lib/services/server-failure-log", async (original) => ({ ...(await original<object>()), recordFailure }));

import { __resetStatsCheck, checkStats, hourlyStatsCheck, STATS_METRICS } from "@/lib/services/stats-check.service";

/**
 * 统计对账：页面用的函数和直接在数据库里重算的对不对得上。
 * 这里用假数据看「对不上时会不会说、对得上时会不会乱说」；SQL 本身由
 * tests/e2e/pilot/feature-failures.spec.ts 在真实数据库上核对。
 */
const NOW = new Date("2026-12-22T06:00:00Z");
/** 数据库重算的结果 */
let truth: { graded: number; avg: number | null; low: number; submitted: number };
let studentTruth: number | null;
let gradedWithoutScore: number;

beforeEach(() => {
  vi.clearAllMocks();
  __resetStatsCheck();
  truth = { graded: 3, avg: 71.123, low: 1, submitted: 4 };
  studentTruth = 82.6;
  gradedWithoutScore = 0;
  prismaMock.$queryRaw.mockImplementation(async (sql: { sql: string }) => {
    if (sql.sql.includes("WITH scoped")) return [{ taskInstanceId: "i1", ...truth }];
    if (sql.sql.includes('"reviewReason" IS NULL')) return [{ n: gradedWithoutScore }];
    return [{ avg: studentTruth }];
  });
  prismaMock.submission.findMany.mockImplementation(async (args: { distinct: string[] }) =>
    args.distinct[0] === "studentId"
      ? [{ studentId: "s1", student: { classId: "c1" } }]
      : [{ taskInstanceId: "i1", taskInstance: { courseId: "k1", status: "published", course: { deletedAt: null } } }]);
  prismaMock.submission.count.mockResolvedValue(5);
  prismaMock.usageEvent.findMany.mockResolvedValue([]);
  shown.computeLiveAnalytics.mockResolvedValue(new Map([["i1", { avgScore: 71.12, submissionCount: 3, lowScoreStudentCount: 1 }]]));
  shown.countSubmittedStudents.mockResolvedValue(new Map([["i1", 4]]));
  shown.getAnalyticsV2Diagnosis.mockResolvedValue({ instanceDiagnostics: [{ instanceId: "i1", avgNormalizedScore: 71.1, submittedStudents: 4 }] });
  shown.getStudentDashboard.mockResolvedValue({ gradeStats: { overall: { avgPercent: 83 } } });
});

const check = () => checkStats({ now: NOW, recheckAfterMs: 0 });

describe("对账", () => {
  it("页面上只取一位小数或整数，不算对不上", async () => {
    expect(await check()).toEqual({ at: NOW, checked: 9, wrong: [], complete: true });
  });

  it.each<[keyof typeof STATS_METRICS, () => void]>([
    ["STATS_TASK_SCORES", () => shown.computeLiveAnalytics.mockResolvedValue(new Map([["i1", { avgScore: 70.5, submissionCount: 3, lowScoreStudentCount: 1 }]]))],
    ["STATS_TASK_SCORES", () => shown.computeLiveAnalytics.mockResolvedValue(new Map())],
    ["STATS_TASK_SUBMITTED", () => shown.countSubmittedStudents.mockResolvedValue(new Map([["i1", 5]]))],
    ["STATS_COURSE_INSIGHTS", () => shown.getAnalyticsV2Diagnosis.mockResolvedValue({ instanceDiagnostics: [{ instanceId: "i1", avgNormalizedScore: null, submittedStudents: 4 }] })],
    ["STATS_STUDENT_AVERAGE", () => shown.getStudentDashboard.mockResolvedValue({ gradeStats: { overall: { avgPercent: 85 } } })],
    ["STATS_GRADED_NO_SCORE", () => { gradedWithoutScore = 2; }],
  ])("%s 算错了，说得出是哪个数字", async (code, breakIt) => {
    breakIt();
    expect((await check()).wrong.map((w) => w.code)).toEqual([code]);
  });

  it("两次取数之间正好有人交卷：再对一次对上了，就不算", async () => {
    shown.countSubmittedStudents.mockResolvedValueOnce(new Map([["i1", 3]]));
    expect((await check()).wrong).toEqual([]);
    expect(shown.countSubmittedStudents).toHaveBeenCalledTimes(2);
  });

  it("算的时候程序报错也算出事，而且不影响对别的数字", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    shown.computeLiveAnalytics.mockRejectedValue(new TypeError("Cannot read '张三'"));
    gradedWithoutScore = 1;
    expect((await check()).wrong).toEqual([{ code: "TypeError", count: 1 }, { code: "STATS_GRADED_NO_SCORE", count: 1 }]);
  });
});

describe("数据库断了一下", () => {
  const down = Object.assign(new Error("Server has closed the connection"), { name: "PrismaClientInitializationError" });

  it("隔一会儿再来一次就好了：不算出事", async () => {
    shown.computeLiveAnalytics.mockRejectedValueOnce(down);
    expect(await check()).toMatchObject({ wrong: [], complete: true });
  });

  it("一直读不到：不说统计算错了，也不说对得上", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    shown.computeLiveAnalytics.mockRejectedValue(down);
    expect(await check()).toMatchObject({ wrong: [], complete: false });
  });
});

describe("还没好的，要连同当时的数据一起重对", () => {
  const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
  const sinceUsed = () => prismaMock.submission.findMany.mock.calls[0][0];

  it("平时只看最近 24 小时", async () => {
    await check();
    expect(sinceUsed()).toMatchObject({ where: { OR: [{ submittedAt: { gte: hoursAgo(24) } }, { gradedAt: { gte: hoursAgo(24) } }] }, take: 20 });
  });

  it("三天前开始对不上、一直没好：从三天前的前一天看起，多看几个", async () => {
    prismaMock.usageEvent.findMany.mockResolvedValue([2, 10, 30, 50, 72].map((h) => ({ createdAt: hoursAgo(h) })));
    await check();
    expect(sinceUsed()).toMatchObject({ where: { OR: [{ submittedAt: { gte: hoursAgo(96) } }, { gradedAt: { gte: hoursAgo(96) } }] }, take: 60 });
  });

  /** 上次对不上的已经被新的数据挤出去了：最近的里面没有它们 */
  const remembered = (...rows: Array<[number, string, string[]]>) => {
    prismaMock.usageEvent.findMany.mockResolvedValue(rows.map(([hours, code, ids]) => ({ createdAt: hoursAgo(hours), metadata: { source: "check", route: "check:stats", code, ids } })));
    prismaMock.user.findMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) => args.where.id.in.map((id) => ({ id, classId: "c9" })));
    prismaMock.course.findMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) => args.where.id.in.map((id) => ({ id })));
  };

  it("对不上的学生被新公布的成绩挤出去了，也要再对他，没好就还算对不上", async () => {
    remembered([1, "STATS_STUDENT_AVERAGE", ["s-old"]], [5, "STATS_STUDENT_AVERAGE", ["s-fixed", "s-old"]]);
    shown.getStudentDashboard.mockImplementation(async (id: string) => ({ gradeStats: { overall: { avgPercent: id === "s-old" ? 60 : 83 } } }));
    expect((await check()).wrong).toEqual([{ code: "STATS_STUDENT_AVERAGE", count: 1, ids: ["s-old"] }]);
    expect(shown.getStudentDashboard.mock.calls.map(([id]) => id)).not.toContain("s-fixed"); // 上一次已经对上了
    shown.getStudentDashboard.mockResolvedValue({ gradeStats: { overall: { avgPercent: 83 } } });
    expect(await check()).toMatchObject({ wrong: [], complete: true });
  });

  it("任务和课程也一样；每个数字只再对它自己上次对不上的", async () => {
    remembered([1, "STATS_TASK_SUBMITTED", ["i-old"]], [1, "STATS_COURSE_INSIGHTS", ["k-old"]]);
    shown.countSubmittedStudents.mockResolvedValue(new Map([["i1", 4], ["i-old", 2]]));
    shown.getAnalyticsV2Diagnosis.mockImplementation(async ({ courseId }: { courseId: string }) => ({ instanceDiagnostics: [{ instanceId: "i1", avgNormalizedScore: courseId === "k-old" ? 50 : 71.1, submittedStudents: 4 }] }));
    expect((await check()).wrong).toEqual([{ code: "STATS_TASK_SUBMITTED", count: 1, ids: ["i-old"] }, { code: "STATS_COURSE_INSIGHTS", count: 1, ids: ["k-old"] }]);
    expect(shown.computeLiveAnalytics.mock.calls[0][0]).toEqual(["i1"]);
  });

  it("很久以前那次已经好了，不再翻旧账", async () => {
    prismaMock.usageEvent.findMany.mockResolvedValue([{ createdAt: hoursAgo(40) }]);
    await check();
    expect(sinceUsed().take).toBe(20);
  });
});

describe("一小时最多对一次", () => {
  const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

  it("对不上的记进功能失败，一小时内不重复对、不重复记", async () => {
    gradedWithoutScore = 1;
    vi.useFakeTimers();
    const first = hourlyStatsCheck(NOW);
    await vi.runAllTimersAsync();
    expect((await first).wrong).toHaveLength(1);
    vi.useRealTimers();
    await hourlyStatsCheck(later(30));
    expect(recordFailure).toHaveBeenCalledTimes(1);
    expect(recordFailure).toHaveBeenCalledWith({ source: "check", feature: "stats", route: "check:stats", code: "STATS_GRADED_NO_SCORE" });
    gradedWithoutScore = 0;
    expect((await hourlyStatsCheck(later(56))).wrong).toEqual([]);
    expect(recordFailure).toHaveBeenCalledTimes(1);
  });

  it("对不上的是哪几个，只记内部编号，下次好再对", async () => {
    shown.countSubmittedStudents.mockResolvedValue(new Map([["i1", 9]]));
    vi.useFakeTimers();
    const first = hourlyStatsCheck(NOW);
    await vi.runAllTimersAsync();
    await first;
    vi.useRealTimers();
    expect(recordFailure).toHaveBeenCalledWith({ source: "check", feature: "stats", route: "check:stats", code: "STATS_TASK_SUBMITTED", ids: ["i1"] });
  });

  it("两个检查同时来，只对一次", async () => {
    await Promise.all([hourlyStatsCheck(NOW), hourlyStatsCheck(NOW)]);
    expect(shown.computeLiveAnalytics).toHaveBeenCalledTimes(1);
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * 功能使用汇总：按功能数人数和次数（不含姓名）、AI 按用途、反馈按页面归到功能、目录外的旧记录单列。
 */

const prismaMock = {
  usageEvent: { groupBy: vi.fn() },
  aiRun: { groupBy: vi.fn() },
  feedback: { findMany: vi.fn() },
};
vi.mock("@/lib/db/prisma", () => ({ prisma: prismaMock }));

const { getUsageReport } = await import("@/lib/services/usage-report.service");

const at = (iso: string) => ({ createdAt: new Date(iso) });

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.usageEvent.groupBy.mockResolvedValue([]);
  prismaMock.aiRun.groupBy.mockResolvedValue([]);
  prismaMock.feedback.findMany.mockResolvedValue([]);
});

describe("getUsageReport", () => {
  it("按功能数不同的人、打开次数和动作次数，记最近一次", async () => {
    prismaMock.usageEvent.groupBy.mockResolvedValue([
      { feature: "grading", action: "open", role: "teacher", userId: "t1", _count: { _all: 3 }, _max: at("2026-12-06T01:00:00Z") },
      { feature: "grading", action: "open", role: "teacher", userId: "t2", _count: { _all: 1 }, _max: at("2026-12-06T05:00:00Z") },
      { feature: "grading", action: "open", role: "admin", userId: "a1", _count: { _all: 1 }, _max: at("2026-12-05T05:00:00Z") },
      { feature: "remind", action: "send", role: "teacher", userId: "t1", _count: { _all: 2 }, _max: at("2026-12-06T02:00:00Z") },
      { feature: "quiz", action: "open", role: "student", userId: "s1", _count: { _all: 2 }, _max: at("2026-12-06T03:00:00Z") },
      { feature: "quiz", action: "submit", role: "student", userId: "s1", _count: { _all: 1 }, _max: at("2026-12-06T03:30:00Z") },
      { feature: "old_feature", action: "open", role: "student", userId: "s1", _count: { _all: 4 }, _max: at("2026-12-01T00:00:00Z") },
    ]);
    const report = await getUsageReport({ days: 14, now: new Date("2026-12-07T00:00:00Z") });
    const grading = report.features.find((f) => f.key === "grading")!;
    expect(grading.people).toEqual({ student: 0, teacher: 2, admin: 1, total: 3 });
    expect(grading.opens).toBe(5);
    expect(grading.lastAt).toBe("2026-12-06T05:00:00.000Z");
    const remind = report.features.find((f) => f.key === "remind")!;
    expect(remind.actions).toEqual({ send: 2 });
    expect(remind.actionLabels.send).toBe("催交");
    const quiz = report.features.find((f) => f.key === "quiz")!;
    expect(quiz).toMatchObject({ opens: 2, actions: { submit: 1 }, people: { student: 1, total: 1 } });
    expect(report.totals.people).toEqual({ student: 1, teacher: 2, admin: 1 });
    expect(report.totals.events).toBe(14);
    expect(report.unknownFeatures).toEqual([{ feature: "old_feature", events: 4 }]);
    // 目录里的每个功能都有一行，没人用的是 0
    expect(report.features.find((f) => f.key === "admin_audit")?.people.total).toBe(0);
    // 不出现任何姓名、账号
    expect(JSON.stringify(report)).not.toMatch(/"(t1|t2|a1|s1)"/);
  });

  it("统计范围按天数往前推", async () => {
    await getUsageReport({ days: 7, now: new Date("2026-12-07T00:00:00Z") });
    const where = prismaMock.usageEvent.groupBy.mock.calls[0][0].where;
    expect(where.createdAt.gte.toISOString()).toBe("2026-11-30T00:00:00.000Z");
    expect(where.createdAt.lte.toISOString()).toBe("2026-12-07T00:00:00.000Z");
  });

  it("AI 按用途汇总调用、失败、人数和费用，并写明用在哪些功能", async () => {
    prismaMock.aiRun.groupBy
      .mockResolvedValueOnce([
        { feature: "insights", status: "succeeded", _count: { _all: 4 }, _sum: { costEstUSD: "0.012" } },
        { feature: "insights", status: "failed", _count: { _all: 1 }, _sum: { costEstUSD: null } },
        { feature: "simulation", status: "succeeded", _count: { _all: 9 }, _sum: { costEstUSD: "0.05" } },
      ])
      .mockResolvedValueOnce([
        { feature: "insights", userId: "t1" },
        { feature: "simulation", userId: "s1" },
        { feature: "simulation", userId: "s2" },
      ]);
    const report = await getUsageReport({ days: 14 });
    expect(report.ai[0]).toMatchObject({ feature: "simulation", calls: 9, failed: 0, people: 2, costUSD: 0.05, usedBy: ["模拟对话"] });
    expect(report.ai[1]).toMatchObject({ feature: "insights", calls: 5, failed: 1, people: 1, costUSD: 0.012 });
    expect(report.ai[1].usedBy).toEqual(["任务 AI 洞察", "数据洞察"]);
    expect(report.totals).toMatchObject({ aiCalls: 14, aiCostUSD: 0.062 });
  });

  it("反馈按提交时的页面和角色归到功能，认不出的只算总数", async () => {
    prismaMock.feedback.findMany.mockResolvedValue([
      { pageUrl: "https://finsim.example/teacher/instances/abc?tab=analytics", userRole: "teacher" },
      { pageUrl: "/sim/xyz", userRole: "student" },
      { pageUrl: "/sim/xyz", userRole: "teacher" },
      { pageUrl: "not a url at all ::", userRole: "student" },
    ]);
    const report = await getUsageReport({ days: 14 });
    expect(report.features.find((f) => f.key === "task_overview")?.feedback).toBe(1);
    expect(report.features.find((f) => f.key === "simulation")?.feedback).toBe(1);
    expect(report.features.find((f) => f.key === "task_preview")?.feedback).toBe(1);
    expect(report.totals.feedback).toBe(4);
  });
});

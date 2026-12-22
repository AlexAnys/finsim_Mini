import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * 功能使用记录：只收登记过的动作、写失败不阻塞、汇总按人按动作。
 */

const prismaMock = {
  usageEvent: { create: vi.fn(), groupBy: vi.fn() },
  user: { findMany: vi.fn() },
};
vi.mock("@/lib/db/prisma", () => ({ prisma: prismaMock }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("recordUsage", () => {
  it("登记过的服务端动作写入", async () => {
    const { recordUsage } = await import("@/lib/services/usage.service");
    prismaMock.usageEvent.create.mockResolvedValue({ id: "u1" });
    const ok = await recordUsage({
      feature: "student_card",
      action: "publish",
      userId: "t1",
      role: "teacher",
      targetType: "TaskInstance",
      targetId: "ti-1",
    });
    expect(ok).toBe(true);
    expect(prismaMock.usageEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ feature: "student_card", action: "publish", userId: "t1", targetId: "ti-1" }),
    });
  });

  it("未登记的功能或动作被丢弃", async () => {
    const { recordUsage } = await import("@/lib/services/usage.service");
    const spy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await recordUsage({ feature: "nope", action: "publish" })).toBe(false);
    expect(await recordUsage({ feature: "student_card", action: "publsh" })).toBe(false);
    expect(prismaMock.usageEvent.create).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("写库失败返回 false，不抛错", async () => {
    const { recordUsage } = await import("@/lib/services/usage.service");
    prismaMock.usageEvent.create.mockRejectedValue(new Error("db down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(recordUsage({ feature: "student_card", action: "publish" })).resolves.toBe(false);
    spy.mockRestore();
  });

  it("过大的附加信息被截断", async () => {
    const { recordUsage } = await import("@/lib/services/usage.service");
    prismaMock.usageEvent.create.mockResolvedValue({ id: "u1" });
    await recordUsage({ feature: "student_card", action: "publish", metadata: { blob: "x".repeat(5000) } });
    expect(prismaMock.usageEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ metadata: { truncated: true } }),
    });
  });
});

describe("summarizeUsage", () => {
  it("按人汇总各动作次数和最近一次，按总次数排序", async () => {
    const { summarizeUsage } = await import("@/lib/services/usage.service");
    prismaMock.usageEvent.groupBy.mockResolvedValue([
      { userId: "t1", role: "teacher", action: "publish", _count: { _all: 2 }, _max: { createdAt: new Date("2026-12-01T00:00:00Z") } },
      { userId: "t1", role: "teacher", action: "teacher_view", _count: { _all: 5 }, _max: { createdAt: new Date("2026-12-03T00:00:00Z") } },
      { userId: "s1", role: "student", action: "submit", _count: { _all: 1 }, _max: { createdAt: new Date("2026-12-02T00:00:00Z") } },
    ]);
    prismaMock.user.findMany.mockResolvedValue([
      { id: "t1", name: "王老师", email: "t1@x.cn" },
      { id: "s1", name: "张三", email: "s1@x.cn" },
    ]);
    const since = new Date("2026-11-05T00:00:00Z");
    const summary = await summarizeUsage("student_card", { since });
    expect(prismaMock.usageEvent.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { feature: "student_card", action: { notIn: ["failed", "blocked"] }, createdAt: { gte: since } } }),
    );
    expect(summary.totalEvents).toBe(8);
    expect(summary.users[0]).toEqual({
      userId: "t1",
      name: "王老师",
      email: "t1@x.cn",
      role: "teacher",
      total: 7,
      actions: { publish: 2, teacher_view: 5 },
      lastAt: "2026-12-03T00:00:00.000Z",
    });
    expect(summary.users[1].name).toBe("张三");
  });

  it("角色取使用当时记下的，不取账号现在的角色", async () => {
    const { summarizeUsage } = await import("@/lib/services/usage.service");
    prismaMock.usageEvent.groupBy.mockResolvedValue([
      { userId: "u1", role: "student", action: "quote", _count: { _all: 3 }, _max: { createdAt: new Date("2026-12-01T00:00:00Z") } },
    ]);
    prismaMock.user.findMany.mockResolvedValue([{ id: "u1", name: "转岗的人", email: "u1@x.cn" }]);
    const summary = await summarizeUsage("student_card");
    expect(summary.users[0].role).toBe("student");
    expect(prismaMock.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ select: { id: true, name: true, email: true } }),
    );
  });

  it("没有记录时不查用户表", async () => {
    const { summarizeUsage } = await import("@/lib/services/usage.service");
    prismaMock.usageEvent.groupBy.mockResolvedValue([]);
    const summary = await summarizeUsage("student_card");
    expect(summary.totalEvents).toBe(0);
    expect(summary.users).toEqual([]);
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });
});

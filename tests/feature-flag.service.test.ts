import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * 试做功能开关：判断规则、读失败的取向、缓存与修改后立即生效、审计。
 */

const prismaMock = {
  featureFlag: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn(), update: vi.fn() },
  featureGrant: { upsert: vi.fn(), deleteMany: vi.fn() },
  user: { findFirst: vi.fn() },
};
vi.mock("@/lib/db/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn() }));
vi.mock("@/lib/services/usage.service", () => ({ summarizeUsage: vi.fn() }));

const T1 = "teacher-1";
const T2 = "teacher-2";

function flagRow(rollout: "off" | "users" | "all", paused = false, userIds: string[] = []) {
  return { key: "student_card", rollout, paused, grants: userIds.map((userId) => ({ userId })) };
}

async function load() {
  const svc = await import("@/lib/services/feature-flag.service");
  svc.invalidateFeatureCache();
  const { logAuditEvent } = await import("@/lib/services/audit.service");
  return { svc, logAuditEvent: vi.mocked(logAuditEvent) };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("decideFeature", () => {
  it("按 off / users / all / paused 判断", async () => {
    const { svc } = await load();
    const users = new Set([T1]);
    expect(svc.decideFeature({ rollout: "off", paused: false, userIds: users }, T1)).toBe(false);
    expect(svc.decideFeature({ rollout: "users", paused: false, userIds: users }, T1)).toBe(true);
    expect(svc.decideFeature({ rollout: "users", paused: false, userIds: users }, T2)).toBe(false);
    expect(svc.decideFeature({ rollout: "users", paused: false, userIds: users }, null)).toBe(false);
    expect(svc.decideFeature({ rollout: "all", paused: false, userIds: users }, T2)).toBe(true);
    expect(svc.decideFeature({ rollout: "all", paused: true, userIds: users }, T1)).toBe(false);
  });
});

describe("isFeatureEnabled", () => {
  it("未登记的功能直接关闭，不读库", async () => {
    const { svc } = await load();
    expect(await svc.isFeatureEnabled("no_such_feature", T1)).toBe(false);
    expect(prismaMock.featureFlag.findUnique).not.toHaveBeenCalled();
  });

  it("表里没有这一行 = 关闭", async () => {
    const { svc } = await load();
    prismaMock.featureFlag.findUnique.mockResolvedValue(null);
    expect(await svc.isFeatureEnabled("student_card", T1)).toBe(false);
  });

  it("只给名单里的人：名单内打开，名单外关闭", async () => {
    const { svc } = await load();
    prismaMock.featureFlag.findUnique.mockResolvedValue(flagRow("users", false, [T1]));
    expect(await svc.isFeatureEnabled("student_card", T1)).toBe(true);
    expect(await svc.isFeatureEnabled("student_card", T2)).toBe(false);
  });

  it("读库失败按关闭处理，不抛错", async () => {
    const { svc } = await load();
    prismaMock.featureFlag.findUnique.mockRejectedValue(new Error("db down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await svc.isFeatureEnabled("student_card", T1)).toBe(false);
    spy.mockRestore();
  });

  it("15 秒内重复判断只读一次库；管理员修改后立即生效", async () => {
    const { svc } = await load();
    prismaMock.featureFlag.findUnique.mockResolvedValueOnce(flagRow("users", false, [T1]));
    expect(await svc.isFeatureEnabled("student_card", T1)).toBe(true);
    expect(await svc.isFeatureEnabled("student_card", T1)).toBe(true);
    expect(prismaMock.featureFlag.findUnique).toHaveBeenCalledTimes(1);

    prismaMock.featureFlag.findUnique.mockResolvedValueOnce(flagRow("users", false, [T1]));
    prismaMock.featureFlag.upsert.mockResolvedValue({ key: "student_card", rollout: "users", paused: true });
    await svc.updateFeatureFlag("student_card", { paused: true }, "admin-1");

    prismaMock.featureFlag.findUnique.mockResolvedValueOnce(flagRow("users", true, [T1]));
    expect(await svc.isFeatureEnabled("student_card", T1)).toBe(false);
  });
});

describe("isFeaturePaused", () => {
  it("读库失败按未停用处理，不把学生正在用的内容收起", async () => {
    const { svc } = await load();
    prismaMock.featureFlag.findUnique.mockRejectedValue(new Error("db down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await svc.isFeaturePaused("student_card")).toBe(false);
    spy.mockRestore();
  });

  it("紧急停用时返回 true", async () => {
    const { svc } = await load();
    prismaMock.featureFlag.findUnique.mockResolvedValue(flagRow("all", true));
    expect(await svc.isFeaturePaused("student_card")).toBe(true);
  });
});

describe("管理员操作", () => {
  it("修改未登记的功能报 FEATURE_NOT_FOUND", async () => {
    const { svc } = await load();
    await expect(svc.updateFeatureFlag("no_such_feature", { rollout: "all" }, "admin-1")).rejects.toThrow(
      "FEATURE_NOT_FOUND",
    );
  });

  it("修改开放范围写审计日志，记录前后状态", async () => {
    const { svc, logAuditEvent } = await load();
    prismaMock.featureFlag.findUnique.mockResolvedValue({ key: "student_card", rollout: "users", paused: false });
    prismaMock.featureFlag.upsert.mockResolvedValue({ key: "student_card", rollout: "all", paused: false });
    await svc.updateFeatureFlag("student_card", { rollout: "all" }, "admin-1");
    expect(logAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "feature_flag.update",
        actorId: "admin-1",
        targetId: "student_card",
        metadata: { before: { rollout: "users", paused: false }, after: { rollout: "all", paused: false } },
      }),
    );
  });

  it("按邮箱加人：找不到账号报 USER_NOT_FOUND", async () => {
    const { svc } = await load();
    prismaMock.user.findFirst.mockResolvedValue(null);
    await expect(svc.grantFeatureByEmail("student_card", "x@y.cn", "admin-1")).rejects.toThrow("USER_NOT_FOUND");
    expect(prismaMock.featureGrant.upsert).not.toHaveBeenCalled();
  });

  it("按邮箱加人：范围是关闭时自动切到只给名单里的人", async () => {
    const { svc, logAuditEvent } = await load();
    prismaMock.user.findFirst.mockResolvedValue({ id: T1, name: "王老师", email: "t1@x.cn", role: "teacher" });
    prismaMock.featureFlag.upsert.mockResolvedValue({ key: "student_card", rollout: "off", paused: false });
    await svc.grantFeatureByEmail("student_card", " T1@x.cn ", "admin-1", "提出者");
    expect(prismaMock.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: { equals: "T1@x.cn", mode: "insensitive" } } }),
    );
    expect(prismaMock.featureFlag.update).toHaveBeenCalledWith({
      where: { key: "student_card" },
      data: { rollout: "users", updatedBy: "admin-1" },
    });
    expect(prismaMock.featureGrant.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: { flagKey: "student_card", userId: T1, note: "提出者", createdBy: "admin-1" },
      }),
    );
    expect(logAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "feature_flag.grant" }));
  });

  it("按邮箱加人：已经对所有人打开时不改范围", async () => {
    const { svc } = await load();
    prismaMock.user.findFirst.mockResolvedValue({ id: T1, name: "王老师", email: "t1@x.cn", role: "teacher" });
    prismaMock.featureFlag.upsert.mockResolvedValue({ key: "student_card", rollout: "all", paused: false });
    await svc.grantFeatureByEmail("student_card", "t1@x.cn", "admin-1");
    expect(prismaMock.featureFlag.update).not.toHaveBeenCalled();
  });

  it("移除名单写审计日志", async () => {
    const { svc, logAuditEvent } = await load();
    prismaMock.featureGrant.deleteMany.mockResolvedValue({ count: 1 });
    await svc.revokeFeatureGrant("student_card", T1, "admin-1");
    expect(prismaMock.featureGrant.deleteMany).toHaveBeenCalledWith({ where: { flagKey: "student_card", userId: T1 } });
    expect(logAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: "feature_flag.revoke", metadata: { userId: T1 } }),
    );
  });
});

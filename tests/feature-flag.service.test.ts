import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * 试做功能开关：判断规则、读失败的取向、缓存与修改后立即生效、审计。
 */

const prismaMock = {
  featureFlag: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn(), update: vi.fn(), create: vi.fn() },
  featureGrant: { upsert: vi.fn(), deleteMany: vi.fn() },
  user: { findFirst: vi.fn() },
  $transaction: vi.fn(),
};
vi.mock("@/lib/db/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn() }));
vi.mock("@/lib/services/usage.service", () => ({ summarizeUsage: vi.fn() }));
// 真实登记里的 student_card 默认所有人打开；另加一个没写默认值的 demo_off，覆盖「默认只给名单」的规则
vi.mock("@/lib/features/registry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features/registry")>();
  const demo = { ...actual.FEATURES[0], key: "demo_off", defaultRollout: undefined };
  const FEATURES = [...actual.FEATURES, demo];
  return { ...actual, FEATURES, getFeatureDefinition: (key: string) => FEATURES.find((f) => f.key === key) };
});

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
  prismaMock.$transaction.mockImplementation(async (fn: (tx: typeof prismaMock) => unknown) => fn(prismaMock));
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

  it("表里没有这一行：没写默认值的功能关闭", async () => {
    const { svc } = await load();
    prismaMock.featureFlag.findUnique.mockResolvedValue(null);
    expect(await svc.isFeatureEnabled("demo_off", T1)).toBe(false);
  });

  it("表里没有这一行：消费优化卡默认对所有老师打开，管理员设成关闭或紧急停用后关闭", async () => {
    const { svc } = await load();
    prismaMock.featureFlag.findUnique.mockResolvedValue(null);
    expect(await svc.isFeatureEnabled("student_card", T1)).toBe(true);
    expect(await svc.isFeatureEnabled("student_card", T2)).toBe(true);
    svc.invalidateFeatureCache();
    prismaMock.featureFlag.findUnique.mockResolvedValue(flagRow("off"));
    expect(await svc.isFeatureEnabled("student_card", T1)).toBe(false);
    svc.invalidateFeatureCache();
    prismaMock.featureFlag.findUnique.mockResolvedValue(flagRow("all", true));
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

describe("缓存与修改的先后", () => {
  it("修改前发出的读库结果晚回来时，不把旧值写回缓存", async () => {
    const { svc } = await load();
    let release: (v: unknown) => void = () => undefined;
    prismaMock.featureFlag.findUnique.mockImplementationOnce(
      () => new Promise((resolve) => (release = resolve)),
    );
    const slow = svc.isFeatureEnabled("student_card", T1);
    svc.invalidateFeatureCache("student_card"); // 管理员在读库途中做了修改
    release(flagRow("users", false, [T1]));
    expect(await slow).toBe(true);

    prismaMock.featureFlag.findUnique.mockResolvedValueOnce(flagRow("users", true, [T1]));
    expect(await svc.isFeatureEnabled("student_card", T1)).toBe(false);
    expect(prismaMock.featureFlag.findUnique).toHaveBeenCalledTimes(2);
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

  it("按邮箱加人：第一次加人时新建开关，范围为只给名单里的人", async () => {
    const { svc, logAuditEvent } = await load();
    prismaMock.user.findFirst.mockResolvedValue({ id: T1, name: "王老师", email: "t1@x.cn", role: "teacher" });
    prismaMock.featureFlag.findUnique.mockResolvedValue(null);
    prismaMock.featureFlag.create.mockResolvedValue({ key: "demo_off", rollout: "users", paused: false });
    const res = await svc.grantFeatureByEmail("demo_off", " T1@x.cn ", "admin-1", "提出者");
    expect(prismaMock.user.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: { equals: "T1@x.cn", mode: "insensitive" } } }),
    );
    expect(prismaMock.featureFlag.create).toHaveBeenCalledWith({
      data: { key: "demo_off", rollout: "users", updatedBy: "admin-1" },
    });
    expect(prismaMock.featureGrant.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: { flagKey: "demo_off", userId: T1, note: "提出者", createdBy: "admin-1" },
      }),
    );
    expect(res.rollout).toBe("users");
    expect(logAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "feature_flag.grant",
        metadata: expect.objectContaining({ createdFlag: true, rollout: "users" }),
      }),
    );
  });

  it("按邮箱加人：默认所有人打开的功能，第一次加人不收窄成名单", async () => {
    const { svc } = await load();
    prismaMock.user.findFirst.mockResolvedValue({ id: T1, name: "王老师", email: "t1@x.cn", role: "teacher" });
    prismaMock.featureFlag.findUnique.mockResolvedValue(null);
    prismaMock.featureFlag.create.mockResolvedValue({ key: "student_card", rollout: "all", paused: false });
    const res = await svc.grantFeatureByEmail("student_card", "t1@x.cn", "admin-1");
    expect(prismaMock.featureFlag.create).toHaveBeenCalledWith({
      data: { key: "student_card", rollout: "all", updatedBy: "admin-1" },
    });
    expect(res.rollout).toBe("all");
  });

  it("第一次只点紧急停用：开放范围保持默认，不悄悄变成关闭", async () => {
    const { svc } = await load();
    prismaMock.featureFlag.findUnique.mockResolvedValue(null);
    prismaMock.featureFlag.upsert.mockResolvedValue({ key: "student_card", rollout: "all", paused: true });
    await svc.updateFeatureFlag("student_card", { paused: true }, "admin-1");
    expect(prismaMock.featureFlag.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: { key: "student_card", rollout: "all", paused: true, updatedBy: "admin-1" } }),
    );
  });

  it("按邮箱加人：管理员已设为关闭的，加人不会重新打开", async () => {
    const { svc } = await load();
    prismaMock.user.findFirst.mockResolvedValue({ id: T2, name: "李老师", email: "t2@x.cn", role: "teacher" });
    prismaMock.featureFlag.findUnique.mockResolvedValue({ key: "student_card", rollout: "off", paused: false });
    const res = await svc.grantFeatureByEmail("student_card", "t2@x.cn", "admin-1");
    expect(prismaMock.featureFlag.create).not.toHaveBeenCalled();
    expect(prismaMock.featureFlag.update).not.toHaveBeenCalled();
    expect(prismaMock.featureFlag.upsert).not.toHaveBeenCalled();
    expect(res.rollout).toBe("off");
  });

  it("按邮箱加人：写名单失败时整体失败，不留审计", async () => {
    const { svc, logAuditEvent } = await load();
    prismaMock.user.findFirst.mockResolvedValue({ id: T1, name: "王老师", email: "t1@x.cn", role: "teacher" });
    prismaMock.featureFlag.findUnique.mockResolvedValue(null);
    prismaMock.featureFlag.create.mockResolvedValue({ key: "student_card", rollout: "users", paused: false });
    prismaMock.featureGrant.upsert.mockRejectedValue(new Error("FK failed"));
    await expect(svc.grantFeatureByEmail("student_card", "t1@x.cn", "admin-1")).rejects.toThrow("FK failed");
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(logAuditEvent).not.toHaveBeenCalled();
  });

  it("移除不在名单里的人报 GRANT_NOT_FOUND，不写审计", async () => {
    const { svc, logAuditEvent } = await load();
    prismaMock.featureGrant.deleteMany.mockResolvedValue({ count: 0 });
    await expect(svc.revokeFeatureGrant("student_card", "nobody", "admin-1")).rejects.toThrow("GRANT_NOT_FOUND");
    expect(logAuditEvent).not.toHaveBeenCalled();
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

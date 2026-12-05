import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * 浏览器上报的三道检查：角色、开关、频率。
 */

vi.mock("@/lib/services/feature-flag.service", () => ({
  isFeatureEnabled: vi.fn(),
  isFeaturePaused: vi.fn(),
}));
vi.mock("@/lib/services/usage.service", () => ({ recordUsage: vi.fn() }));

const flags = await import("@/lib/services/feature-flag.service");
const usage = await import("@/lib/services/usage.service");
const { recordClientUsage, __clearClientUsageQuota } = await import("@/lib/services/usage-client.service");

const base = { feature: "student_card", userId: "u1" };

beforeEach(() => {
  vi.clearAllMocks();
  __clearClientUsageQuota();
  vi.mocked(flags.isFeaturePaused).mockResolvedValue(false);
  vi.mocked(flags.isFeatureEnabled).mockResolvedValue(true);
  vi.mocked(usage.recordUsage).mockResolvedValue(true);
});

describe("recordClientUsage", () => {
  it("学生不能上报「老师查看」", async () => {
    const r = await recordClientUsage({ ...base, action: "teacher_view", role: "student" });
    expect(r).toEqual({ recorded: false, reason: "ACTION_NOT_ALLOWED" });
    expect(usage.recordUsage).not.toHaveBeenCalled();
  });

  it("只属于服务端的动作（学生提交）不能由浏览器上报", async () => {
    const r = await recordClientUsage({ ...base, action: "submit", role: "student" });
    expect(r).toEqual({ recorded: false, reason: "ACTION_NOT_ALLOWED" });
  });

  it("功能没对这位老师打开时不记", async () => {
    vi.mocked(flags.isFeatureEnabled).mockResolvedValue(false);
    const r = await recordClientUsage({ ...base, action: "teacher_view", role: "teacher" });
    expect(r).toEqual({ recorded: false, reason: "FEATURE_NOT_ENABLED" });
    expect(usage.recordUsage).not.toHaveBeenCalled();
  });

  it("学生上报不看老师名单，但紧急停用时不记", async () => {
    vi.mocked(flags.isFeatureEnabled).mockResolvedValue(false);
    expect(await recordClientUsage({ ...base, action: "quote", role: "student" })).toEqual({ recorded: true });
    vi.mocked(flags.isFeaturePaused).mockResolvedValue(true);
    expect(await recordClientUsage({ ...base, action: "quote", role: "student" })).toEqual({
      recorded: false,
      reason: "FEATURE_PAUSED",
    });
  });

  it("每人每功能每分钟最多 60 条", async () => {
    for (let i = 0; i < 60; i += 1) {
      expect((await recordClientUsage({ ...base, action: "quote", role: "student" })).recorded).toBe(true);
    }
    expect(await recordClientUsage({ ...base, action: "quote", role: "student" })).toEqual({
      recorded: false,
      reason: "RATE_LIMITED",
    });
    expect((await recordClientUsage({ ...base, userId: "u2", action: "quote", role: "student" })).recorded).toBe(true);
  });

  it("写库失败如实返回", async () => {
    vi.mocked(usage.recordUsage).mockResolvedValue(false);
    expect(await recordClientUsage({ ...base, action: "quote", role: "student" })).toEqual({
      recorded: false,
      reason: "WRITE_FAILED",
    });
  });
});

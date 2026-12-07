import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * 功能目录的自动使用记录：按地址认功能、按角色过滤、去重、限频、试做开关。
 */

const recordUsage = vi.fn();
const isFeatureEnabled = vi.fn();
const isFeaturePaused = vi.fn();
vi.mock("@/lib/services/usage.service", () => ({ recordUsage }));
vi.mock("@/lib/services/feature-flag.service", () => ({ isFeatureEnabled, isFeaturePaused }));

const { trackUsage, __resetUsageTracking, OPEN_DEDUPE_MS } = await import("@/lib/services/usage-tracking.service");

beforeEach(() => {
  vi.clearAllMocks();
  __resetUsageTracking();
  recordUsage.mockResolvedValue(true);
  isFeatureEnabled.mockResolvedValue(true);
  isFeaturePaused.mockResolvedValue(false);
});
afterEach(() => vi.useRealTimers());

describe("trackUsage", () => {
  it("打开页面：按地址和角色认出功能，只记功能和人，不存地址", async () => {
    const out = await trackUsage({ userId: "t1", role: "teacher", path: "/teacher/courses/c-1" });
    expect(out).toEqual({ recorded: true, feature: "course_structure", action: "open" });
    expect(recordUsage).toHaveBeenCalledWith({ feature: "course_structure", action: "open", userId: "t1", role: "teacher" });
  });

  it("不认识的地址、学生打开老师地址都不记", async () => {
    expect(await trackUsage({ userId: "s1", role: "student", path: "/nowhere" })).toEqual({ recorded: false, reason: "UNKNOWN_PAGE" });
    expect(await trackUsage({ userId: "s1", role: "student", path: "/teacher/dashboard" })).toEqual({ recorded: false, reason: "UNKNOWN_PAGE" });
    expect(recordUsage).not.toHaveBeenCalled();
  });

  it("页面里的功能：角色不对、动作没登记都不记", async () => {
    expect(await trackUsage({ userId: "s1", role: "student", feature: "grading" })).toEqual({ recorded: false, reason: "ROLE_NOT_ALLOWED" });
    expect(await trackUsage({ userId: "t1", role: "teacher", feature: "review_release", action: "delete" })).toEqual({ recorded: false, reason: "ACTION_NOT_ALLOWED" });
    expect(await trackUsage({ userId: "t1", role: "teacher", feature: "nope" })).toEqual({ recorded: false, reason: "UNKNOWN_FEATURE" });
    expect(recordUsage).not.toHaveBeenCalled();
  });

  // Codex 审查 #54：交卷、发布、催交只能由服务端在成功后记录，浏览器上报的不收，否则能凭空造出「交过卷」
  it("只由服务端记录的动作（交卷、发布、催交），浏览器上报一律不收", async () => {
    expect(await trackUsage({ userId: "s1", role: "student", feature: "quiz", action: "submit" })).toEqual({ recorded: false, reason: "ACTION_NOT_ALLOWED" });
    expect(await trackUsage({ userId: "s1", role: "student", feature: "simulation", action: "submit" })).toEqual({ recorded: false, reason: "ACTION_NOT_ALLOWED" });
    expect(await trackUsage({ userId: "t1", role: "teacher", feature: "publish_task", action: "publish" })).toEqual({ recorded: false, reason: "ACTION_NOT_ALLOWED" });
    expect(await trackUsage({ userId: "t1", role: "teacher", feature: "remind", action: "send" })).toEqual({ recorded: false, reason: "ACTION_NOT_ALLOWED" });
    expect(recordUsage).not.toHaveBeenCalled();
    expect(await trackUsage({ userId: "s1", role: "student", feature: "quiz" })).toEqual({ recorded: true, feature: "quiz", action: "open" });
  });

  it("登记过的按钮动作照记", async () => {
    const out = await trackUsage({ userId: "t1", role: "teacher", feature: "review_release", action: "release" });
    expect(out).toEqual({ recorded: true, feature: "review_release", action: "release" });
  });

  it("同一人同一功能 30 分钟内只记一次打开，过了再记；不同人互不影响", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T08:00:00Z"));
    await trackUsage({ userId: "s1", role: "student", path: "/grades" });
    expect(await trackUsage({ userId: "s1", role: "student", path: "/grades" })).toEqual({ recorded: false, reason: "DUPLICATE" });
    expect((await trackUsage({ userId: "s2", role: "student", path: "/grades" })).recorded).toBe(true);
    vi.setSystemTime(new Date(Date.now() + OPEN_DEDUPE_MS + 1));
    expect((await trackUsage({ userId: "s1", role: "student", path: "/grades" })).recorded).toBe(true);
    expect(recordUsage).toHaveBeenCalledTimes(3);
  });

  it("写库失败不算记过，下次还能再记", async () => {
    recordUsage.mockResolvedValueOnce(false);
    expect(await trackUsage({ userId: "s1", role: "student", path: "/grades" })).toEqual({ recorded: false, reason: "WRITE_FAILED" });
    expect((await trackUsage({ userId: "s1", role: "student", path: "/grades" })).recorded).toBe(true);
  });

  it("每人每分钟最多 60 次上报（重复的也算），过一分钟恢复；不同人互不影响", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T08:00:00Z"));
    for (let i = 0; i < 60; i += 1) await trackUsage({ userId: "s1", role: "student", path: "/grades" });
    expect(await trackUsage({ userId: "s1", role: "student", path: "/tasks" })).toEqual({ recorded: false, reason: "RATE_LIMITED" });
    expect((await trackUsage({ userId: "s2", role: "student", path: "/tasks" })).recorded).toBe(true);
    vi.setSystemTime(new Date(Date.now() + 60_001));
    expect((await trackUsage({ userId: "s1", role: "student", path: "/tasks" })).recorded).toBe(true);
  });

  it("试做功能：老师没打开或紧急停用时不记", async () => {
    isFeatureEnabled.mockResolvedValue(false);
    expect(await trackUsage({ userId: "t1", role: "teacher", feature: "student_card" })).toEqual({ recorded: false, reason: "FEATURE_OFF" });
    isFeatureEnabled.mockResolvedValue(true);
    isFeaturePaused.mockResolvedValue(true);
    expect(await trackUsage({ userId: "s1", role: "student", feature: "student_card" })).toEqual({ recorded: false, reason: "FEATURE_OFF" });
    expect(recordUsage).not.toHaveBeenCalled();
  });
});

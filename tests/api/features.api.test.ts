/**
 * 试做功能相关路由：
 *   GET  /api/features                     当前用户能看到的功能
 *   POST /api/usage                        浏览器上报使用（只收 clientActions，身份取自登录态）
 *   PATCH /api/admin/features/[key]        仅管理员
 *   POST /api/admin/features/[key]/grants  仅管理员
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fixtureUsers, mockAuthResult, mockAuthError } from "../_fixtures/users";
import { buildJsonRequest, makeRouteContext } from "../_fixtures/requests";

vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/services/feature-flag.service", () => ({
  listEnabledFeatures: vi.fn(),
  updateFeatureFlag: vi.fn(),
  grantFeatureByEmail: vi.fn(),
}));
vi.mock("@/lib/services/usage.service", () => ({ recordUsage: vi.fn() }));

const { requireAuth, requireRole } = await import("@/lib/auth/guards");
const flags = await import("@/lib/services/feature-flag.service");
const usage = await import("@/lib/services/usage.service");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/features", () => {
  it("未登录 401", async () => {
    vi.mocked(requireAuth).mockResolvedValue(mockAuthError(401, "UNAUTHORIZED", "未登录") as never);
    const { GET } = await import("@/app/api/features/route");
    expect((await GET()).status).toBe(401);
  });

  it("返回当前用户能看到的功能", async () => {
    vi.mocked(requireAuth).mockResolvedValue(mockAuthResult(fixtureUsers.teacher1) as never);
    vi.mocked(flags.listEnabledFeatures).mockResolvedValue(["student_card"]);
    const { GET } = await import("@/app/api/features/route");
    const res = await GET();
    expect(await res.json()).toEqual({ success: true, data: { enabled: ["student_card"] } });
    expect(flags.listEnabledFeatures).toHaveBeenCalledWith(fixtureUsers.teacher1.id);
  });
});

describe("POST /api/usage", () => {
  it("只属于服务端的动作被拒绝", async () => {
    vi.mocked(requireAuth).mockResolvedValue(mockAuthResult(fixtureUsers.studentA1) as never);
    const { POST } = await import("@/app/api/usage/route");
    const res = await POST(buildJsonRequest("/api/usage", "POST", { feature: "student_card", action: "submit" }));
    expect(res.status).toBe(400);
    expect(usage.recordUsage).not.toHaveBeenCalled();
  });

  it("身份和角色取自登录态，不取请求体", async () => {
    vi.mocked(requireAuth).mockResolvedValue(mockAuthResult(fixtureUsers.studentA1) as never);
    vi.mocked(usage.recordUsage).mockResolvedValue(true);
    const { POST } = await import("@/app/api/usage/route");
    const res = await POST(
      buildJsonRequest("/api/usage", "POST", {
        feature: "student_card",
        action: "quote",
        targetId: "ti-1",
        userId: "someone-else",
      }),
    );
    expect(res.status).toBe(200);
    expect(usage.recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        feature: "student_card",
        action: "quote",
        targetId: "ti-1",
        userId: fixtureUsers.studentA1.id,
        role: "student",
        source: "client",
      }),
    );
  });
});

describe("PATCH /api/admin/features/[key]", () => {
  it("非管理员 403", async () => {
    vi.mocked(requireRole).mockResolvedValue(mockAuthError(403, "FORBIDDEN", "权限不足") as never);
    const { PATCH } = await import("@/app/api/admin/features/[key]/route");
    const res = await PATCH(
      buildJsonRequest("/api/admin/features/student_card", "PATCH", { rollout: "all" }),
      makeRouteContext({ key: "student_card" }),
    );
    expect(res.status).toBe(403);
    expect(flags.updateFeatureFlag).not.toHaveBeenCalled();
  });

  it("空修改 400", async () => {
    vi.mocked(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.admin) as never);
    const { PATCH } = await import("@/app/api/admin/features/[key]/route");
    const res = await PATCH(
      buildJsonRequest("/api/admin/features/student_card", "PATCH", {}),
      makeRouteContext({ key: "student_card" }),
    );
    expect(res.status).toBe(400);
  });

  it("未登记的功能 404", async () => {
    vi.mocked(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.admin) as never);
    vi.mocked(flags.updateFeatureFlag).mockRejectedValue(new Error("FEATURE_NOT_FOUND"));
    const { PATCH } = await import("@/app/api/admin/features/[key]/route");
    const res = await PATCH(
      buildJsonRequest("/api/admin/features/nope", "PATCH", { paused: true }),
      makeRouteContext({ key: "nope" }),
    );
    expect(res.status).toBe(404);
  });

  it("管理员修改，操作人取自登录态", async () => {
    vi.mocked(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.admin) as never);
    vi.mocked(flags.updateFeatureFlag).mockResolvedValue({ key: "student_card", rollout: "all", paused: false });
    const { PATCH } = await import("@/app/api/admin/features/[key]/route");
    const res = await PATCH(
      buildJsonRequest("/api/admin/features/student_card", "PATCH", { rollout: "all" }),
      makeRouteContext({ key: "student_card" }),
    );
    expect(res.status).toBe(200);
    expect(flags.updateFeatureFlag).toHaveBeenCalledWith("student_card", { rollout: "all" }, fixtureUsers.admin.id);
  });
});

describe("POST /api/admin/features/[key]/grants", () => {
  it("邮箱格式不对 400", async () => {
    vi.mocked(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.admin) as never);
    const { POST } = await import("@/app/api/admin/features/[key]/grants/route");
    const res = await POST(
      buildJsonRequest("/api/admin/features/student_card/grants", "POST", { email: "not-an-email" }),
      makeRouteContext({ key: "student_card" }),
    );
    expect(res.status).toBe(400);
  });

  it("找不到账号 404", async () => {
    vi.mocked(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.admin) as never);
    vi.mocked(flags.grantFeatureByEmail).mockRejectedValue(new Error("USER_NOT_FOUND"));
    const { POST } = await import("@/app/api/admin/features/[key]/grants/route");
    const res = await POST(
      buildJsonRequest("/api/admin/features/student_card/grants", "POST", { email: "a@b.cn" }),
      makeRouteContext({ key: "student_card" }),
    );
    expect(res.status).toBe(404);
  });
});

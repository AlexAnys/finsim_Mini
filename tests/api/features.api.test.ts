/**
 * 试做功能相关路由，每个至少 200 + 401 + 403（无 403 的公开登录接口除外）：
 *   GET    /api/features
 *   POST   /api/usage
 *   GET    /api/admin/features
 *   PATCH  /api/admin/features/[key]
 *   POST   /api/admin/features/[key]/grants
 *   DELETE /api/admin/features/[key]/grants/[userId]
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fixtureUsers, mockAuthResult, mockAuthError } from "../_fixtures/users";
import { buildJsonRequest, makeRouteContext } from "../_fixtures/requests";

vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/services/feature-flag.service", () => ({
  listEnabledFeatures: vi.fn(),
  listPausedFeatures: vi.fn(),
  listFeaturesForAdmin: vi.fn(),
  updateFeatureFlag: vi.fn(),
  grantFeatureByEmail: vi.fn(),
  revokeFeatureGrant: vi.fn(),
}));
vi.mock("@/lib/services/usage-client.service", () => ({ recordClientUsage: vi.fn() }));

const { requireAuth, requireRole } = await import("@/lib/auth/guards");
const flags = await import("@/lib/services/feature-flag.service");
const usageClient = await import("@/lib/services/usage-client.service");

const unauth = () => mockAuthError(401, "UNAUTHORIZED", "未登录") as never;
const forbidden = () => mockAuthError(403, "FORBIDDEN", "权限不足") as never;
const as = (u: (typeof fixtureUsers)[keyof typeof fixtureUsers]) => mockAuthResult(u) as never;

const key = makeRouteContext({ key: "student_card" });
const grantCtx = makeRouteContext({ key: "student_card", userId: fixtureUsers.teacher1.id });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/features", () => {
  it("401 未登录", async () => {
    vi.mocked(requireAuth).mockResolvedValue(unauth());
    const { GET } = await import("@/app/api/features/route");
    expect((await GET()).status).toBe(401);
  });

  it("200 返回当前用户能看到的功能和紧急停用的功能", async () => {
    vi.mocked(requireAuth).mockResolvedValue(as(fixtureUsers.teacher1));
    vi.mocked(flags.listEnabledFeatures).mockResolvedValue(["student_card"]);
    vi.mocked(flags.listPausedFeatures).mockResolvedValue([]);
    const { GET } = await import("@/app/api/features/route");
    const res = await GET();
    expect(await res.json()).toEqual({ success: true, data: { enabled: ["student_card"], paused: [] } });
    expect(flags.listEnabledFeatures).toHaveBeenCalledWith(fixtureUsers.teacher1.id);
  });
});

describe("GET /api/features · 学生", () => {
  it("200 学生看不到试做入口，但能知道哪些功能被紧急停用", async () => {
    vi.mocked(requireAuth).mockResolvedValue(as(fixtureUsers.studentA1));
    vi.mocked(flags.listEnabledFeatures).mockResolvedValue([]);
    vi.mocked(flags.listPausedFeatures).mockResolvedValue(["student_card"]);
    const { GET } = await import("@/app/api/features/route");
    expect(await (await GET()).json()).toEqual({ success: true, data: { enabled: [], paused: ["student_card"] } });
  });
});

describe("POST /api/usage", () => {
  const req = (body: unknown) => buildJsonRequest("/api/usage", "POST", body);

  it("401 未登录", async () => {
    vi.mocked(requireAuth).mockResolvedValue(unauth());
    const { POST } = await import("@/app/api/usage/route");
    expect((await POST(req({ feature: "student_card", action: "quote" }))).status).toBe(401);
    expect(usageClient.recordClientUsage).not.toHaveBeenCalled();
  });

  it("400 不允许的动作", async () => {
    vi.mocked(requireAuth).mockResolvedValue(as(fixtureUsers.studentA1));
    vi.mocked(usageClient.recordClientUsage).mockResolvedValue({ recorded: false, reason: "ACTION_NOT_ALLOWED" });
    const { POST } = await import("@/app/api/usage/route");
    expect((await POST(req({ feature: "student_card", action: "teacher_view" }))).status).toBe(400);
  });

  it("429 上报太频繁", async () => {
    vi.mocked(requireAuth).mockResolvedValue(as(fixtureUsers.studentA1));
    vi.mocked(usageClient.recordClientUsage).mockResolvedValue({ recorded: false, reason: "RATE_LIMITED" });
    const { POST } = await import("@/app/api/usage/route");
    expect((await POST(req({ feature: "student_card", action: "quote" }))).status).toBe(429);
  });

  it("200 身份和角色取自登录态，不取请求体", async () => {
    vi.mocked(requireAuth).mockResolvedValue(as(fixtureUsers.studentA1));
    vi.mocked(usageClient.recordClientUsage).mockResolvedValue({ recorded: true });
    const { POST } = await import("@/app/api/usage/route");
    const res = await POST(
      req({ feature: "student_card", action: "quote", targetId: "ti-1", userId: "someone-else", role: "admin" }),
    );
    expect(res.status).toBe(200);
    expect(usageClient.recordClientUsage).toHaveBeenCalledWith({
      feature: "student_card",
      action: "quote",
      targetId: "ti-1",
      userId: fixtureUsers.studentA1.id,
      role: "student",
    });
  });
});

describe("GET /api/admin/features", () => {
  it("401 未登录", async () => {
    vi.mocked(requireRole).mockResolvedValue(unauth());
    const { GET } = await import("@/app/api/admin/features/route");
    expect((await GET()).status).toBe(401);
  });

  it("403 非管理员", async () => {
    vi.mocked(requireRole).mockResolvedValue(forbidden());
    const { GET } = await import("@/app/api/admin/features/route");
    expect((await GET()).status).toBe(403);
    expect(flags.listFeaturesForAdmin).not.toHaveBeenCalled();
  });

  it("200 管理员", async () => {
    vi.mocked(requireRole).mockResolvedValue(as(fixtureUsers.admin));
    vi.mocked(flags.listFeaturesForAdmin).mockResolvedValue([]);
    const { GET } = await import("@/app/api/admin/features/route");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(requireRole).toHaveBeenCalledWith(["admin"]);
  });
});

describe("PATCH /api/admin/features/[key]", () => {
  const req = (body: unknown) => buildJsonRequest("/api/admin/features/student_card", "PATCH", body);

  it("401 未登录", async () => {
    vi.mocked(requireRole).mockResolvedValue(unauth());
    const { PATCH } = await import("@/app/api/admin/features/[key]/route");
    expect((await PATCH(req({ rollout: "all" }), key)).status).toBe(401);
  });

  it("403 非管理员", async () => {
    vi.mocked(requireRole).mockResolvedValue(forbidden());
    const { PATCH } = await import("@/app/api/admin/features/[key]/route");
    expect((await PATCH(req({ rollout: "all" }), key)).status).toBe(403);
    expect(flags.updateFeatureFlag).not.toHaveBeenCalled();
  });

  it("400 空修改", async () => {
    vi.mocked(requireRole).mockResolvedValue(as(fixtureUsers.admin));
    const { PATCH } = await import("@/app/api/admin/features/[key]/route");
    expect((await PATCH(req({}), key)).status).toBe(400);
  });

  it("404 未登记的功能", async () => {
    vi.mocked(requireRole).mockResolvedValue(as(fixtureUsers.admin));
    vi.mocked(flags.updateFeatureFlag).mockRejectedValue(new Error("FEATURE_NOT_FOUND"));
    const { PATCH } = await import("@/app/api/admin/features/[key]/route");
    expect((await PATCH(req({ paused: true }), makeRouteContext({ key: "nope" }))).status).toBe(404);
  });

  it("200 管理员修改，操作人取自登录态", async () => {
    vi.mocked(requireRole).mockResolvedValue(as(fixtureUsers.admin));
    vi.mocked(flags.updateFeatureFlag).mockResolvedValue({ key: "student_card", rollout: "all", paused: false });
    const { PATCH } = await import("@/app/api/admin/features/[key]/route");
    expect((await PATCH(req({ rollout: "all" }), key)).status).toBe(200);
    expect(flags.updateFeatureFlag).toHaveBeenCalledWith("student_card", { rollout: "all" }, fixtureUsers.admin.id);
  });
});

describe("POST /api/admin/features/[key]/grants", () => {
  const req = (body: unknown) => buildJsonRequest("/api/admin/features/student_card/grants", "POST", body);

  it("401 未登录", async () => {
    vi.mocked(requireRole).mockResolvedValue(unauth());
    const { POST } = await import("@/app/api/admin/features/[key]/grants/route");
    expect((await POST(req({ email: "a@b.cn" }), key)).status).toBe(401);
  });

  it("403 非管理员", async () => {
    vi.mocked(requireRole).mockResolvedValue(forbidden());
    const { POST } = await import("@/app/api/admin/features/[key]/grants/route");
    expect((await POST(req({ email: "a@b.cn" }), key)).status).toBe(403);
    expect(flags.grantFeatureByEmail).not.toHaveBeenCalled();
  });

  it("400 邮箱格式不对", async () => {
    vi.mocked(requireRole).mockResolvedValue(as(fixtureUsers.admin));
    const { POST } = await import("@/app/api/admin/features/[key]/grants/route");
    expect((await POST(req({ email: "not-an-email" }), key)).status).toBe(400);
  });

  it("404 找不到账号", async () => {
    vi.mocked(requireRole).mockResolvedValue(as(fixtureUsers.admin));
    vi.mocked(flags.grantFeatureByEmail).mockRejectedValue(new Error("USER_NOT_FOUND"));
    const { POST } = await import("@/app/api/admin/features/[key]/grants/route");
    expect((await POST(req({ email: "a@b.cn" }), key)).status).toBe(404);
  });

  it("200 管理员加人", async () => {
    vi.mocked(requireRole).mockResolvedValue(as(fixtureUsers.admin));
    vi.mocked(flags.grantFeatureByEmail).mockResolvedValue({
      id: fixtureUsers.teacher1.id,
      name: "王教授",
      email: fixtureUsers.teacher1.email,
      role: "teacher",
      rollout: "users",
    } as never);
    const { POST } = await import("@/app/api/admin/features/[key]/grants/route");
    const res = await POST(req({ email: fixtureUsers.teacher1.email, note: "提出者" }), key);
    expect(res.status).toBe(200);
    expect(flags.grantFeatureByEmail).toHaveBeenCalledWith(
      "student_card",
      fixtureUsers.teacher1.email,
      fixtureUsers.admin.id,
      "提出者",
    );
  });
});

describe("DELETE /api/admin/features/[key]/grants/[userId]", () => {
  const req = () =>
    buildJsonRequest(`/api/admin/features/student_card/grants/${fixtureUsers.teacher1.id}`, "DELETE");

  it("401 未登录", async () => {
    vi.mocked(requireRole).mockResolvedValue(unauth());
    const { DELETE } = await import("@/app/api/admin/features/[key]/grants/[userId]/route");
    expect((await DELETE(req(), grantCtx)).status).toBe(401);
  });

  it("403 非管理员", async () => {
    vi.mocked(requireRole).mockResolvedValue(forbidden());
    const { DELETE } = await import("@/app/api/admin/features/[key]/grants/[userId]/route");
    expect((await DELETE(req(), grantCtx)).status).toBe(403);
    expect(flags.revokeFeatureGrant).not.toHaveBeenCalled();
  });

  it("404 名单里没有这个人", async () => {
    vi.mocked(requireRole).mockResolvedValue(as(fixtureUsers.admin));
    vi.mocked(flags.revokeFeatureGrant).mockRejectedValue(new Error("GRANT_NOT_FOUND"));
    const { DELETE } = await import("@/app/api/admin/features/[key]/grants/[userId]/route");
    expect((await DELETE(req(), grantCtx)).status).toBe(404);
  });

  it("200 管理员移除", async () => {
    vi.mocked(requireRole).mockResolvedValue(as(fixtureUsers.admin));
    vi.mocked(flags.revokeFeatureGrant).mockResolvedValue(undefined);
    const { DELETE } = await import("@/app/api/admin/features/[key]/grants/[userId]/route");
    expect((await DELETE(req(), grantCtx)).status).toBe(200);
    expect(flags.revokeFeatureGrant).toHaveBeenCalledWith(
      "student_card",
      fixtureUsers.teacher1.id,
      fixtureUsers.admin.id,
    );
  });
});

/**
 * 功能目录使用记录相关路由（200 + 401 + 403/400）：
 *   POST /api/usage/track
 *   GET  /api/admin/usage
 *   GET  /api/admin/usage/[key]
 *   GET  /api/cron/usage-report
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fixtureUsers, mockAuthResult, mockAuthError } from "../_fixtures/users";
import { buildJsonRequest, buildGetRequest, makeRouteContext } from "../_fixtures/requests";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn(), getSession: vi.fn() }));
vi.mock("@/lib/services/usage-tracking.service", () => ({ trackUsage: vi.fn() }));
vi.mock("@/lib/services/feature-trouble.service", () => ({ getFeatureReview: vi.fn() }));
vi.mock("@/lib/services/usage.service", () => ({ summarizeUsage: vi.fn() }));

const { requireAuth, requireRole, getSession } = await import("@/lib/auth/guards");
const tracking = await import("@/lib/services/usage-tracking.service");
const report = await import("@/lib/services/feature-trouble.service");
const usage = await import("@/lib/services/usage.service");

const unauth = () => mockAuthError(401, "UNAUTHORIZED", "未登录") as never;
const forbidden = () => mockAuthError(403, "FORBIDDEN", "权限不足") as never;
const as = (u: (typeof fixtureUsers)[keyof typeof fixtureUsers]) => mockAuthResult(u) as never;
const fakeReport = { days: 14, features: [], ai: [], totals: {}, unknownFeatures: [] } as never;

beforeEach(() => {
  vi.clearAllMocks();
});

describe("POST /api/usage/track", () => {
  const req = (body: unknown) => buildJsonRequest("/api/usage/track", "POST", body);

  it("401 未登录不记", async () => {
    vi.mocked(requireAuth).mockResolvedValue(unauth());
    const { POST } = await import("@/app/api/usage/track/route");
    expect((await POST(req({ path: "/grades" }))).status).toBe(401);
    expect(tracking.trackUsage).not.toHaveBeenCalled();
  });

  it("400 参数不对（地址要以 / 开头，不能夹带别的字段）", async () => {
    vi.mocked(requireAuth).mockResolvedValue(as(fixtureUsers.studentA1));
    const { POST } = await import("@/app/api/usage/track/route");
    expect((await POST(req({ path: "grades" }))).status).toBe(400);
    expect((await POST(req({ path: "/grades", userId: "someone-else" }))).status).toBe(400);
    expect((await POST(req({}))).status).toBe(400);
    expect(tracking.trackUsage).not.toHaveBeenCalled();
  });

  it("200 身份和角色取自登录态", async () => {
    vi.mocked(requireAuth).mockResolvedValue(as(fixtureUsers.studentA1));
    vi.mocked(tracking.trackUsage).mockResolvedValue({ recorded: true, feature: "student_grades", action: "open" });
    const { POST } = await import("@/app/api/usage/track/route");
    const res = await POST(req({ path: "/grades" }));
    expect(res.status).toBe(200);
    expect(tracking.trackUsage).toHaveBeenCalledWith({ path: "/grades", userId: fixtureUsers.studentA1.id, role: "student" });
  });

  it("200 不认识的地址也返回成功（只是不记），不让页面报错", async () => {
    vi.mocked(requireAuth).mockResolvedValue(as(fixtureUsers.studentA1));
    vi.mocked(tracking.trackUsage).mockResolvedValue({ recorded: false, reason: "UNKNOWN_PAGE" });
    const { POST } = await import("@/app/api/usage/track/route");
    expect((await POST(req({ path: "/nowhere" }))).status).toBe(200);
  });

  it("429 上报太频繁", async () => {
    vi.mocked(requireAuth).mockResolvedValue(as(fixtureUsers.studentA1));
    vi.mocked(tracking.trackUsage).mockResolvedValue({ recorded: false, reason: "RATE_LIMITED" });
    const { POST } = await import("@/app/api/usage/track/route");
    expect((await POST(req({ feature: "quiz" }))).status).toBe(429);
  });
});

describe("GET /api/admin/usage", () => {
  it("401 未登录", async () => {
    vi.mocked(requireRole).mockResolvedValue(unauth());
    const { GET } = await import("@/app/api/admin/usage/route");
    expect((await GET(buildGetRequest("/api/admin/usage"))).status).toBe(401);
  });

  it("403 老师看不到", async () => {
    vi.mocked(requireRole).mockResolvedValue(forbidden());
    const { GET } = await import("@/app/api/admin/usage/route");
    expect((await GET(buildGetRequest("/api/admin/usage"))).status).toBe(403);
    expect(requireRole).toHaveBeenCalledWith(["admin"]);
    expect(report.getFeatureReview).not.toHaveBeenCalled();
  });

  it("200 管理员默认看近 14 天，可选天数；天数不合法 400", async () => {
    vi.mocked(requireRole).mockResolvedValue(as(fixtureUsers.admin));
    vi.mocked(report.getFeatureReview).mockResolvedValue(fakeReport);
    const { GET } = await import("@/app/api/admin/usage/route");
    expect((await GET(buildGetRequest("/api/admin/usage"))).status).toBe(200);
    expect(report.getFeatureReview).toHaveBeenLastCalledWith({ days: 14 });
    await GET(buildGetRequest("/api/admin/usage", { days: "30" }));
    expect(report.getFeatureReview).toHaveBeenLastCalledWith({ days: 30 });
    expect((await GET(buildGetRequest("/api/admin/usage", { days: "999" }))).status).toBe(400);
  });
});

describe("GET /api/admin/usage/[key]", () => {
  const ctx = (key: string) => makeRouteContext({ key });

  it("401 / 403", async () => {
    const { GET } = await import("@/app/api/admin/usage/[key]/route");
    vi.mocked(requireRole).mockResolvedValue(unauth());
    expect((await GET(buildGetRequest("/api/admin/usage/grading"), ctx("grading"))).status).toBe(401);
    vi.mocked(requireRole).mockResolvedValue(forbidden());
    expect((await GET(buildGetRequest("/api/admin/usage/grading"), ctx("grading"))).status).toBe(403);
    expect(usage.summarizeUsage).not.toHaveBeenCalled();
  });

  it("404 目录里没有的功能", async () => {
    vi.mocked(requireRole).mockResolvedValue(as(fixtureUsers.admin));
    const { GET } = await import("@/app/api/admin/usage/[key]/route");
    expect((await GET(buildGetRequest("/api/admin/usage/nope"), ctx("nope"))).status).toBe(404);
  });

  it("200 管理员看这个功能是谁用的", async () => {
    vi.mocked(requireRole).mockResolvedValue(as(fixtureUsers.admin));
    vi.mocked(usage.summarizeUsage).mockResolvedValue({ feature: "grading", since: "", totalEvents: 0, users: [] });
    const { GET } = await import("@/app/api/admin/usage/[key]/route");
    const res = await GET(buildGetRequest("/api/admin/usage/grading", { days: "7" }), ctx("grading"));
    expect(res.status).toBe(200);
    const [feature, opts] = vi.mocked(usage.summarizeUsage).mock.calls[0];
    expect(feature).toBe("grading");
    expect(Date.now() - opts!.since!.getTime()).toBeGreaterThan(7 * 86_400_000 - 5_000);
  });
});

describe("GET /api/cron/usage-report", () => {
  const original = process.env.CRON_TOKEN;
  afterEach(() => {
    process.env.CRON_TOKEN = original;
  });
  const withToken = (token: string) =>
    new NextRequest("http://localhost:3000/api/cron/usage-report?days=14", { headers: { "x-cron-token": token } });

  it("200 服务器脚本带 cron token", async () => {
    process.env.CRON_TOKEN = "secret-token";
    vi.mocked(report.getFeatureReview).mockResolvedValue(fakeReport);
    const { GET } = await import("@/app/api/cron/usage-report/route");
    expect((await GET(withToken("secret-token"))).status).toBe(200);
    expect(getSession).not.toHaveBeenCalled();
  });

  it("401 token 不对且不是管理员", async () => {
    process.env.CRON_TOKEN = "secret-token";
    vi.mocked(getSession).mockResolvedValue({ user: { ...fixtureUsers.teacher1, role: "teacher" } } as never);
    const { GET } = await import("@/app/api/cron/usage-report/route");
    expect((await GET(withToken("wrong"))).status).toBe(401);
    vi.mocked(getSession).mockResolvedValue(null as never);
    expect((await GET(withToken("wrong"))).status).toBe(401);
    expect(report.getFeatureReview).not.toHaveBeenCalled();
  });

  it("没设 CRON_TOKEN 时空 token 不放行，管理员可以", async () => {
    delete process.env.CRON_TOKEN;
    vi.mocked(getSession).mockResolvedValue(null as never);
    const { GET } = await import("@/app/api/cron/usage-report/route");
    expect((await GET(withToken(""))).status).toBe(401);
    vi.mocked(getSession).mockResolvedValue({ user: { ...fixtureUsers.admin, role: "admin" } } as never);
    vi.mocked(report.getFeatureReview).mockResolvedValue(fakeReport);
    expect((await GET(withToken(""))).status).toBe(200);
  });
});

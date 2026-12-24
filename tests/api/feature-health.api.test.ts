/** GET /api/cron/feature-health：服务器脚本取核心功能失败情况 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { fixtureUsers } from "../_fixtures/users";

vi.mock("@/lib/auth/guards", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/services/feature-health.service", () => ({ getFeatureHealth: vi.fn() }));

const { getSession } = await import("@/lib/auth/guards");
const { getFeatureHealth } = await import("@/lib/services/feature-health.service");
const { GET } = await import("@/app/api/cron/feature-health/route");

const call = (token?: string) =>
  GET(new NextRequest("http://localhost:3000/api/cron/feature-health", { headers: token === undefined ? {} : { "x-cron-token": token } }));

describe("GET /api/cron/feature-health", () => {
  const original = process.env.CRON_TOKEN;
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_TOKEN = "secret-token";
    vi.mocked(getFeatureHealth).mockResolvedValue({ functions: [] } as never);
    vi.mocked(getSession).mockResolvedValue(null as never);
  });
  afterEach(() => {
    process.env.CRON_TOKEN = original;
  });

  it("200 带对的 token", async () => {
    const response = await call("secret-token");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: { functions: [] } });
  });
  it("401 没登录、token 不对，或登录的是老师", async () => {
    expect((await call()).status).toBe(401);
    expect((await call("wrong")).status).toBe(401);
    vi.mocked(getSession).mockResolvedValue({ user: { ...fixtureUsers.teacher1, role: "teacher" } } as never);
    expect((await call("wrong")).status).toBe(401);
    expect(getFeatureHealth).not.toHaveBeenCalled();
  });
  it("没设 CRON_TOKEN 时空 token 不放行，管理员可以", async () => {
    delete process.env.CRON_TOKEN;
    expect((await call("")).status).toBe(401);
    vi.mocked(getSession).mockResolvedValue({ user: { ...fixtureUsers.admin, role: "admin" } } as never);
    expect((await call()).status).toBe(200);
  });
});

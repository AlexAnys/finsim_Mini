import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({ prismaMock: { usageEvent: { create: vi.fn() } } }));
vi.mock("@/lib/db/prisma", () => ({ prisma: prismaMock }));

import { handleServiceError } from "@/lib/api-utils";
import { __resetClientFailures, recordClientFailure } from "@/lib/services/client-failure.service";
import { recordRequestError, routeOfFile } from "@/lib/services/request-error";
import { clearServerFailures, failureCode, listServerFailures, listUnsavedFailures, recordBlocked, recordFailure, recordServerFailure } from "@/lib/services/server-failure-log";

/** 出错的记录：存进使用记录表（重启不丢），只有功能、地址、错误类别，没有原文。 */
const STACK = "at POST (/app/.next/server/app/api/submissions/route.js:1:1)";
const EPOCH = new Date(0);
const saved = () => prismaMock.usageEvent.create.mock.calls.map(([args]) => args.data);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("DATABASE_URL", "postgresql://test");
  vi.spyOn(console, "error").mockImplementation(() => {});
  prismaMock.usageEvent.create.mockResolvedValue({});
  clearServerFailures();
  __resetClientFailures();
});

describe("接口出错", () => {
  it("写进使用记录表，只有功能、地址和错误类别", async () => {
    recordServerFailure(new TypeError("Cannot read '张三的作答'"), STACK);
    await vi.waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0]).toEqual({
      feature: "submit", action: "failed", userId: undefined, role: undefined,
      metadata: { source: "api", route: "/api/submissions", code: "TypeError" },
    });
    await vi.waitFor(() => expect(listUnsavedFailures(EPOCH)).toEqual([]));
  });

  it("数据库写不进去时留在内存里，等着补", async () => {
    prismaMock.usageEvent.create.mockRejectedValue(new Error("P1001"));
    await recordFailure({ source: "api", feature: "submit", route: "/api/submissions", code: "P1001" });
    expect(listUnsavedFailures(EPOCH)).toMatchObject([{ feature: "submit", code: "P1001", saved: false }]);
  });

  it("整站出错时一分钟最多写 60 条，其余留在内存里；内存也有上限", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-22T06:00:00Z") });
    for (let i = 0; i < 600; i++) await recordFailure({ source: "api", feature: "submit", route: "/api/submissions", code: "Error" });
    vi.useRealTimers();
    expect(saved()).toHaveLength(60);
    expect(listServerFailures(EPOCH)).toHaveLength(500);
  });

  it("连不上外部服务记成外部服务的问题，不当成我们的程序错", () => {
    expect(failureCode(new TypeError("fetch failed"))).toBe("UPSTREAM_FETCH_FAILED");
    expect(failureCode(new TypeError("x is undefined"))).toBe("TypeError");
    expect(failureCode(new Error("张三的作答"))).toBe("Error");
    expect(failureCode("boom")).toBe("UnknownError");
  });
});

describe("被提示挡住（看设计合不合理用）", () => {
  it("业务提示记成 blocked；没登录、没权限、找不到、太频繁、AI 报错不记", async () => {
    recordBlocked("TASK_CONFIG_INCOMPLETE", STACK);
    for (const code of ["FORBIDDEN", "UNAUTHORIZED", "SUBMISSION_NOT_FOUND", "AI_TIMEOUT", "RATE_LIMITED", "张三"]) recordBlocked(code, STACK);
    await vi.waitFor(() => expect(saved()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(saved()).toEqual([expect.objectContaining({ feature: "submit", action: "blocked", metadata: { source: "api", route: "/api/submissions", code: "TASK_CONFIG_INCOMPLETE" } })]);
    expect(listServerFailures(EPOCH)).toEqual([]); // 不算坏了
  });

  it("handleServiceError 的回复和以前一样", async () => {
    const response = handleServiceError(new Error("FORBIDDEN"));
    expect(response.status).toBe(403);
    expect(saved()).toEqual([]);
  });
});

describe("页面出错", () => {
  const crash = { path: "/teacher/courses/clx123?tab=grades", kind: "page" as const, code: "TypeError", userId: "t1", role: "teacher" };

  it("记到功能上，不存带 id 的地址", async () => {
    expect(await recordClientFailure(crash)).toBe(true);
    expect(saved()[0]).toMatchObject({ action: "failed", userId: "t1", role: "teacher", metadata: { source: "page", code: "TypeError" } });
    expect(JSON.stringify(saved())).not.toContain("clx123");
    expect(saved()[0].metadata.route).toBe(`page:${saved()[0].feature}`);
  });

  it("同一个人同一处 10 分钟只算一次；一个人一小时最多 20 次", async () => {
    expect([await recordClientFailure(crash), await recordClientFailure(crash)]).toEqual([true, false]);
    expect(await recordClientFailure({ ...crash, userId: "t2" })).toBe(true);
    const many = [];
    for (let i = 0; i < 30; i++) many.push(await recordClientFailure({ ...crash, code: `Error${String.fromCharCode(65 + i)}` }));
    expect(many.filter(Boolean)).toHaveLength(19);
  });

  it("服务器渲染页面出错：认得出功能；跳转、404 和用户关掉页面不算", async () => {
    expect(routeOfFile("/app/(student)/sim/[id]/page")).toBe("/sim/[id]");
    expect(routeOfFile("/app/api/submissions/route")).toBe("/api/submissions");
    await recordRequestError(new TypeError("x"), { routePath: "/app/api/submissions/route", routeType: "route" });
    await recordRequestError(new TypeError("x"), { routePath: "/app/(student)/sim/[id]/page", routeType: "render" });
    await recordRequestError(Object.assign(new Error("x"), { digest: "NEXT_REDIRECT;replace;/login" }), { routePath: "/app/page", routeType: "render" });
    await recordRequestError(Object.assign(new Error("aborted"), { code: "ECONNRESET" }), { routePath: "/app/page", routeType: "render" });
    expect(listServerFailures(EPOCH)).toMatchObject([
      { source: "api", feature: "submit", route: "/api/submissions" },
      { source: "render", feature: "simulation", route: "/sim/[id]" },
    ]);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({ prismaMock: { usageEvent: { create: vi.fn() } } }));
vi.mock("@/lib/db/prisma", () => ({ prisma: prismaMock }));

import { Prisma } from "@prisma/client";
import { handleServiceError } from "@/lib/api-utils";
import { recordLoginFailure } from "@/lib/auth/login-failure";
import { __resetClientFailures, recordClientFailure } from "@/lib/services/client-failure.service";
import { recordRequestError, routeOfFile } from "@/lib/services/request-error";
import { clearServerFailures, failureCode, listServerFailures, listUnsavedFailures, placeOf, recordBlocked, recordFailure, recordServerFailure } from "@/lib/services/server-failure-log";

/** 出错的记录：存进使用记录表（重启不丢），只有功能、地址、错误类别，没有原文。 */
const STACK = "at POST (/app/.next/server/app/api/submissions/route.js:1:1)";
const EPOCH = new Date(0);
const saved = () => prismaMock.usageEvent.create.mock.calls.map(([args]) => args.data);

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("DATABASE_URL", "postgresql://test");
  vi.spyOn(console, "error").mockImplementation(() => {});
  prismaMock.usageEvent.create.mockResolvedValue({});
  clearServerFailures();
  __resetClientFailures();
});

describe("接口出错", () => {
  it("写进使用记录表，只有功能、地址和错误类别", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("APP_GIT_SHA", "c".repeat(40));
    recordServerFailure(Object.assign(new TypeError("Cannot read '张三的作答'"), { stack: "TypeError\n at x (/app/.next/server/chunks/12.js:3:4)" }), { user: { id: "s1", role: "student" }, feature: "submit" }, STACK);
    await vi.waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0]).toEqual({
      feature: "submit", action: "failed", userId: "s1", role: "student",
      metadata: { source: "api", route: "/api/submissions", code: "TypeError", place: "chunks/12.js:3:4", build: "c".repeat(12) },
    });
    await vi.waitFor(() => expect(listUnsavedFailures(EPOCH)).toEqual([]));
  });

  it("数据库写不进去时留在内存里，等着补", async () => {
    prismaMock.usageEvent.create.mockRejectedValue(new Error("P1001"));
    await recordFailure({ source: "api", feature: "submit", route: "/api/submissions", code: "P1001" });
    expect(listUnsavedFailures(EPOCH)).toMatchObject([{ feature: "submit", code: "P1001", saved: false }]);
  });

  it("整站出错时一分钟最多写 20 条，其余留在内存里；内存也有上限", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-22T06:00:00Z") });
    for (let i = 0; i < 600; i++) await recordFailure({ source: "api", feature: "submit", route: "/api/submissions", code: "Error" });
    vi.useRealTimers();
    expect(saved()).toHaveLength(20);
    expect(listServerFailures(EPOCH)).toHaveLength(500);
  });

  describe("记下出错的位置：只有构建产物或源码的文件和行列，没有报错原文", () => {
    const FRAME = "    at c (/app/.next/server/chunks/6149.js:404:40892)";
    const withStack = (message: string, stack: string) => placeOf(Object.assign(new TypeError(message), { stack }));
    const at = (frames: string) => withStack("张三的作答", `TypeError: 张三的作答\n${frames}`);

    it("正式构建：最靠里的三处，跳过依赖包和 Node 自己的", () => {
      vi.stubEnv("NODE_ENV", "production");
      expect(at(`    at node:internal/x:1:1\n    at y (/app/node_modules/ai/lib/index.js:10:3)\n${FRAME}\n${FRAME}
    at async GET (/app/.next/server/app/api/lms/tasks/[id]/route.js:1:22)\n    at async /app/.next/server/chunks/12.js:3:4\n    at z (/app/.next/server/chunks/13.js:1:1)`))
        .toBe("chunks/6149.js:404:40892 app/api/lms/tasks/[id]/route.js:1:22 chunks/12.js:3:4");
      expect(at("    at getX (/repo/lib/services/a.service.ts:10:3)")).toBeNull();
    });

    it("本机开发：源码的文件和行列", () => {
      expect(at("    at getX (/repo/lib/services/a.service.ts:10:3)\n    at y (/repo/lib/b.ts:1:1)")).toBe("lib/services/a.service.ts:10:3 lib/b.ts:1:1");
      expect([at("    at 张三 (evil)"), placeOf("x"), withStack("x", "")]).toEqual([null, null, null]);
    });

    it("作答写成堆栈的样子，也带不出来", () => {
      vi.stubEnv("NODE_ENV", "production");
      const fake = "    at x (/app/.next/server/chunks/zhangsan-13800138000.js:1:1)";
      for (const message of [fake, `Invalid value:\n${fake}`, `Invalid value:\n${fake}\n`, `a\n${fake}\nb\n${fake}`]) {
        expect(withStack(message, `TypeError: ${message}\n${FRAME}`)).toBe("chunks/6149.js:404:40892");
      }
      // 原文后来被改过，对不上堆栈里的：不记。改成了一行的，只看最后连着的那一段
      expect(withStack(`改过的\n${fake}`, `TypeError: 原来的\n${fake}\n${FRAME}`)).toBeNull();
      expect(withStack("改过的", `TypeError: 原来的\n${fake}\n结尾\n${FRAME}`)).toBe("chunks/6149.js:404:40892");
    });
  });

  it("连不上外部服务记成外部服务的问题，不当成我们的程序错", () => {
    expect(failureCode(new TypeError("fetch failed"))).toBe("UPSTREAM_FETCH_FAILED");
    expect(failureCode(new TypeError("x is undefined"))).toBe("TypeError");
    expect(failureCode(new Error("张三的作答"))).toBe("Error");
    expect(failureCode("boom")).toBe("UnknownError");
  });
});

describe("对方发来的东西不对，不算功能坏了（不登录也能随便发）", () => {
  const post = (body: string, headers: Record<string, string> = {}) => new Request("http://x", { method: "POST", body, headers });
  const caught = (promise: Promise<unknown>) => promise.then(() => { throw new Error("应该抛错"); }, (err: unknown) => err);

  it("不是 JSON、不是表单：回 400，不记失败", async () => {
    for (const err of [await caught(post("oops").json()), await caught(post("oops").formData()), await caught(post("oops", { "content-type": "multipart/form-data; boundary=a" }).formData())]) {
      expect(handleServiceError(err).status).toBe(400);
    }
    expect(listServerFailures(EPOCH)).toEqual([]);
  });

  it("AI 返回的 JSON 读不出来，仍然是我们要处理的失败", () => {
    let err: unknown;
    try { JSON.parse("oops"); } catch (e) { err = e; }
    expect(handleServiceError(err).status).toBe(500);
    expect(listServerFailures(EPOCH)).toMatchObject([{ code: "SyntaxError" }]);
  });

  it("传到一半断开、带了数据库存不了的字符：不记", () => {
    recordServerFailure(Object.assign(new Error("aborted"), { code: "ECONNRESET" }));
    recordServerFailure(new Error('invalid byte sequence for encoding "UTF8": 0x00'));
    expect(listServerFailures(EPOCH)).toEqual([]);
  });
});

describe("登录坏了", () => {
  // 生产构建会把类名压缩掉，所以这里的 name 都是一个字母
  const authError = (type: string, cause: unknown) => Object.assign(new Error("x", { cause: { err: cause } }), { name: "s", type });

  it("登录过程自己出错、数据库读不到，都记到登录上", () => {
    recordLoginFailure(authError("CallbackRouteError", new Error("Invalid salt version")));
    recordLoginFailure(authError("JWTSessionError", new Prisma.PrismaClientKnownRequestError("Server has closed the connection", { code: "P1017", clientVersion: "6" })));
    expect(listServerFailures(EPOCH)).toMatchObject([
      { feature: "login", route: "/api/auth/[...nextauth]", code: "Error" },
      { feature: "login", route: "/api/auth/[...nextauth]", code: "P1017" },
    ]);
  });

  it("密码错误、过期或伪造的登录状态、邮箱带怪字符：不记", () => {
    recordLoginFailure(Object.assign(new Error("x"), { name: "s", type: "CredentialsSignin" }));
    recordLoginFailure(authError("JWTSessionError", new Error("no matching decryption secret")));
    recordLoginFailure(authError("CallbackRouteError", new Error('invalid byte sequence for encoding "UTF8": 0x00')));
    expect(listServerFailures(EPOCH)).toEqual([]);
  });
});

describe("被提示挡住（看设计合不合理用）", () => {
  it("业务提示记成 blocked；没登录、没权限、找不到、太频繁、AI 报错不记", async () => {
    for (let i = 0; i < 10; i++) recordBlocked("TASK_CONFIG_INCOMPLETE", { feature: "submit" }, STACK); // 一个人连点十下，只算一次
    for (const code of ["FORBIDDEN", "UNAUTHORIZED", "SUBMISSION_NOT_FOUND", "AI_TIMEOUT", "RATE_LIMITED", "张三"]) recordBlocked(code, {}, STACK);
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
    for (let i = 0; i < 30; i++) many.push(await recordClientFailure({ ...crash, code: `E${i}` }));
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
      { source: "api", feature: "student_grades", route: "/api/submissions" },
      { source: "render", feature: "simulation", route: "/sim/[id]" },
    ]);
  });
});

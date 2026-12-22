import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const { requireAuth, recordClientFailure } = vi.hoisted(() => ({ requireAuth: vi.fn(), recordClientFailure: vi.fn() }));
vi.mock("@/lib/auth/guards", () => ({ requireAuth }));
vi.mock("@/lib/services/client-failure.service", () => ({ recordClientFailure }));

import { POST } from "@/app/api/usage/failure/route";

const post = (body: unknown) => POST(new NextRequest("http://localhost/api/usage/failure", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));

beforeEach(() => {
  vi.clearAllMocks();
  requireAuth.mockResolvedValue({ error: null, session: { user: { id: "s1", role: "student" } } });
  recordClientFailure.mockResolvedValue(true);
});

describe("POST /api/usage/failure", () => {
  it("用户和角色只取登录态", async () => {
    const response = await post({ path: "/sim/1", kind: "page", code: "TypeError" });
    expect((await response.json()).data).toEqual({ recorded: true });
    expect(recordClientFailure).toHaveBeenCalledWith({ path: "/sim/1", kind: "page", code: "TypeError", userId: "s1", role: "student" });
  });

  it.each([
    ["报错原文", { path: "/sim/1", kind: "page", code: "Cannot read 张三" }],
    ["自己编的错误类型（会写进公开的问题单）", { path: "/sim/1", kind: "page", code: "PrismaClientZhangSanCheatedError" }],
    ["多余的内容", { path: "/sim/1", kind: "page", code: "TypeError", message: "张三的作答" }],
    ["别的网站的地址", { path: "https://evil.example/", kind: "page", code: "TypeError" }],
    ["没有的类别", { path: "/sim/1", kind: "check", code: "TypeError" }],
    ["不是 JSON", "oops"],
  ])("不收%s", async (_name, body) => {
    expect((await post(body)).status).toBe(400);
    expect(recordClientFailure).not.toHaveBeenCalled();
  });

  it("没登录的不收", async () => {
    requireAuth.mockResolvedValue({ error: NextResponse.json({}, { status: 401 }) });
    expect((await post({ path: "/", kind: "page", code: "TypeError" })).status).toBe(401);
  });
});

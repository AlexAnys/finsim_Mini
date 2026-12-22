import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ prisma: {
  aiRun: { findMany: vi.fn() },
  asyncJob: { findMany: vi.fn() },
  submission: { count: vi.fn() },
} }));

import { prisma } from "@/lib/db/prisma";
import { handleServiceError } from "@/lib/api-utils";
import { classifyFailure, detectIncidents, failureSignature, getFeatureHealth, type Outcome } from "@/lib/services/feature-health.service";
import { clearServerFailures, listServerFailures, recordServerFailure, routeFromStack } from "@/lib/services/server-failure-log";

const NOW = new Date("2026-12-22T06:00:00Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const fn = (f: unknown) => f as ReturnType<typeof vi.fn>;

type Run = { feature: string; status: string; createdAt: Date; userId: string; model: string; error: string | null; metadata: unknown };
type Job = { id: string; type: string; status: string; completedAt: Date; entityId: string | null; error: string | null };
let runs: Run[];
let gradingRuns: Array<{ model: string; error: string; metadata: unknown }>;
let jobs: Job[];

const run = (minutes: number, over: Partial<Run> = {}): Run => ({
  feature: "simulation", status: "failed", createdAt: ago(minutes), userId: `student-${minutes}`, model: "deepseek-v4-flash",
  error: "Too Many Requests", metadata: {}, ...over,
});
const ok = (minutes: number, over: Partial<Run> = {}) => run(minutes, { status: "succeeded", error: null, ...over });
const job = (minutes: number, over: Partial<Job> = {}): Job => ({
  id: `job-${minutes}`, type: "submission_grade", status: "failed", completedAt: ago(minutes), entityId: `sub-${minutes}`, error: "AI_TIMEOUT", ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  clearServerFailures();
  runs = []; gradingRuns = []; jobs = [];
  fn(prisma.aiRun.findMany).mockImplementation(async (args) => (args.where.status === "failed" ? gradingRuns : runs));
  fn(prisma.asyncJob.findMany).mockImplementation(async () => jobs);
  fn(prisma.submission.count).mockResolvedValue(1);
});

const find = async (key: string) => (await getFeatureHealth({ now: NOW })).functions.find((f) => f.key === key);

describe("连续失败才算出事", () => {
  it("学生模拟对话连着失败 3 次：报出开始时间、人数、原因和模型", async () => {
    runs = [ok(40), run(30), run(20), run(10, { userId: "student-20" })];
    expect((await find("chat"))?.incident).toMatchObject({
      startedAt: ago(30).toISOString(), lastFailureAt: ago(10).toISOString(), recoveredAt: null,
      failures: 3, affected: 2, unit: "人", withoutScore: null,
      reasons: [{ reason: "rate_limit", signature: "", count: 3 }], models: ["deepseek-v4-flash"],
    });
  });

  it("失败 2 次、或中间成功过，不算", async () => {
    runs = [ok(50), run(40), run(30), ok(20), run(10), run(5)];
    expect(await find("chat")).toMatchObject({ lastSuccessAt: ago(20).toISOString(), incident: null });
  });

  it("时好时坏：最近 10 次失败 5 次也算", async () => {
    runs = Array.from({ length: 10 }, (_, i) => (i % 2 ? run(30 - i) : ok(30 - i)));
    expect((await find("chat"))?.incident).toMatchObject({ failures: 5, recoveredAt: null });
  });

  it("主模型失败、备用模型答上了，学生没受影响，不算失败；两个都失败只算一次", async () => {
    const both = (minutes: number, second: string) => [
      run(minutes, { userId: "s", metadata: { fallback: false } }),
      run(minutes - 0.2, { userId: "s", metadata: { fallback: true }, status: second, error: second === "failed" ? "AI_TIMEOUT" : null }),
    ];
    runs = [...both(30, "succeeded"), ...both(20, "succeeded"), ...both(10, "succeeded")];
    expect((await find("chat"))?.incident).toBeNull();
    runs = [...both(30, "failed"), ...both(20, "failed")];
    expect((await find("chat"))?.incident).toBeNull();
    runs = [...both(30, "failed"), ...both(20, "failed"), ...both(10, "failed")];
    expect((await find("chat"))?.incident).toMatchObject({ failures: 3, reasons: [{ reason: "rate_limit", count: 3 }] });
  });

  it("老师点「测试连接」填错了，不算学生对话出事", async () => {
    runs = [run(30), run(20), run(10)].map((r) => ({ ...r, metadata: { probe: "test-connection" } }));
    expect(await find("chat")).toBeUndefined();
  });

  it("批改自动重批满 3 次才标失败，所以一份就报，并说明还有几份没成绩", async () => {
    jobs = [job(60, { status: "succeeded", error: null }), job(10)];
    expect((await find("grading"))?.incident).toMatchObject({
      failures: 1, affected: 1, unit: "份作业", withoutScore: 1, reasons: [{ reason: "timeout", signature: "AI_TIMEOUT", count: 1 }],
    });
    expect(fn(prisma.submission.count).mock.calls[0][0].where).toEqual({ id: { in: ["sub-10"] }, deletedAt: null, status: { not: "graded" } });
  });

  it("测验批改只留下「没批完」时，从那份作业的 AI 调用里找真正原因", async () => {
    jobs = [job(10, { error: "QUIZ_GRADING_INCOMPLETE" })];
    gradingRuns = [{ model: "deepseek-v4-flash", error: "Insufficient Balance", metadata: { submissionId: "sub-10" } }];
    expect((await find("grading"))?.incident).toMatchObject({ reasons: [{ reason: "quota" }], models: ["deepseek-v4-flash"] });
  });
});

describe("恢复", () => {
  const fails = [run(300), run(290), run(280)];
  it("有成功、而且 2 小时没再失败，就是恢复", async () => {
    runs = [...fails, ok(270)];
    expect((await find("chat"))?.incident).toMatchObject({ recoveredAt: ago(270).toISOString() });
  });
  it("刚成功一两次还不算；连着成功 8 次马上算", () => {
    const at = (minutes: number, good: boolean): Outcome => ({ at: ago(minutes), ok: good, error: "AI_TIMEOUT" });
    const failures = [at(30, false), at(29, false), at(28, false)];
    expect(detectIncidents([...failures, at(20, true), at(19, true)], NOW)[0].recoveredAt).toBeNull();
    const eight = Array.from({ length: 8 }, (_, i) => at(20 - i, true));
    expect(detectIncidents([...failures, ...eight], NOW)[0].recoveredAt).toEqual(ago(20));
  });
  it("没人再用过，就不能说恢复", async () => {
    runs = fails;
    expect((await find("chat"))?.incident).toMatchObject({ recoveredAt: null });
  });
  it("恢复后又连着失败，是新的一次", async () => {
    runs = [...fails, ok(270), run(30), run(20), run(10)];
    expect((await find("chat"))?.incident).toMatchObject({ startedAt: ago(30).toISOString(), failures: 3, recoveredAt: null });
  });
});

describe("接口意外报错（以前没有记录）", () => {
  it("handleServiceError 的 500 会记下来；业务拒绝和 AI 服务报错不记（AI 的在 AiRun 里）", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    handleServiceError(new TypeError("Cannot read properties of undefined (reading '张三的作答')"));
    handleServiceError("boom");
    handleServiceError(new Error("AI_PROVIDER_NOT_CONFIGURED: deepseek"));
    handleServiceError(new Error("FORBIDDEN"));
    handleServiceError(new Error("AI_TIMEOUT"));
    expect(listServerFailures(new Date(0)).map((f) => f.code)).toEqual(["TypeError", "UnknownError", "AI_PROVIDER_NOT_CONFIGURED"]);
  });

  it("认得出源码和生产构建里的接口路径", () => {
    expect(routeFromStack("at GET (/repo/app/api/lms/tasks/[id]/route.ts:10:3)")).toBe("/api/lms/tasks/[id]");
    expect(routeFromStack("at c (/app/.next/server/app/api/submissions/route.js:1:234)")).toBe("/api/submissions");
    expect(routeFromStack("at x (/app/.next/server/chunks/12.js:1:2)")).toBe("unknown");
    expect(routeFromStack(undefined)).toBe("unknown");
  });

  it("同一个接口 1 小时内 3 次才报；分散的不报", async () => {
    vi.useFakeTimers();
    const stack = "at POST (/app/.next/server/app/api/submissions/route.js:1:1)";
    const at = (minutes: number) => { vi.setSystemTime(ago(minutes)); recordServerFailure(new TypeError("x"), stack); };
    at(300); at(200); at(20); at(15);
    expect(await find("api:/api/submissions")).toBeUndefined();
    at(10);
    expect(await find("api:/api/submissions")).toMatchObject({
      name: "学生交卷", kind: "api", incident: { failures: 3, affected: null, reasons: [{ reason: "code", signature: "TypeError", count: 3 }] },
    });
    vi.useRealTimers();
  });
});

describe("原因归类和公开特征", () => {
  it.each([
    ["Insufficient Balance", "quota", ""],
    ["Authentication Fails, Your api key: ****abcd is invalid", "auth", ""],
    ["429 Too Many Requests", "rate_limit", "HTTP 429"],
    ["Content Exists Risk", "content_blocked", ""],
    ["AI_TIMEOUT", "timeout", "AI_TIMEOUT"],
    ["This operation was aborted", "timeout", ""],
    ["Server Overloaded (HTTP 503)", "provider", "HTTP 503"],
    ["Insufficient Balance (HTTP 402)", "quota", "HTTP 402"],
    ["fetch failed: ECONNRESET", "provider", "ECONNRESET"],
    ["Controlled upstream failure 503", "provider", "HTTP 503"],
    ["AI_PROVIDER_NOT_CONFIGURED: deepseek", "not_configured", "AI_PROVIDER_NOT_CONFIGURED"],
    ["STUCK_TIMEOUT_GAVE_UP", "stuck", "STUCK_TIMEOUT_GAVE_UP"],
    ["AI_EVIDENCE_INVALID", "evidence", "AI_EVIDENCE_INVALID"],
    ["MISSING_SIMULATION_DATA", "missing_data", "MISSING_SIMULATION_DATA"],
    ["ATTACHMENT_EXTRACTION_INCOMPLETE", "attachment", "ATTACHMENT_EXTRACTION_INCOMPLETE"],
    ["P2024", "database", "P2024"],
    ['[{"code":"too_small","path":["rubricBreakdown",0,"score"],"message":"x"}]', "format", "too_small @ rubricBreakdown[].score"],
    ['[{"code":"custom","path":["zhangsan"],"message":"x"}]', "format", "custom @ *"],
    ['[{"code":"invalid_type","path":["reply"],"message":"被截断的', "format", "invalid"],
  ])("%s", (error, reason, signature) => {
    expect(classifyFailure(error)).toBe(reason);
    expect(failureSignature(error)).toBe(signature);
  });

  it("学生作答里出现「429」「余额」「quota」，仍然认成格式不对", () => {
    const error = `Unexpected token '我', "我的余额 quota 429 api key"... is not valid JSON`;
    expect(classifyFailure(error)).toBe("format");
    expect(failureSignature(error)).toBe("AI 返回的 JSON 读不出来");
  });

  it("输出里没有姓名、邮箱、id 和报错原文", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const secrets = ["张三丰", "zhangsanfeng", "student1@finsim.edu.cn", "sub-secret", "user-secret", "我认为应急资金"];
    const nasty = [
      `Unexpected token '张', "张三丰：我认为应急资金"... is not valid JSON`,
      '[{"code":"unrecognized_keys","keys":["zhangsanfeng"],"path":["张三丰","zhangsanfeng"],"message":"我认为应急资金"}]',
      "provider error 503 for student1@finsim.edu.cn 张三丰",
      "张三丰 zhangsanfeng 我认为应急资金",
    ];
    runs = nasty.map((error, i) => run(40 - i, { error, userId: "user-secret", model: "张三丰", metadata: { submissionId: "sub-secret" } }));
    jobs = nasty.map((error, i) => job(20 - i, { error, entityId: "sub-secret" }));
    for (const error of nasty) for (let i = 0; i < 3; i++) handleServiceError(new Error(error));
    const report = await getFeatureHealth();
    const text = JSON.stringify(await getFeatureHealth({ now: NOW })) + JSON.stringify(report);
    expect(report.functions.some((f) => f.kind === "api")).toBe(true);
    for (const secret of secrets) expect(text).not.toContain(secret);
  });
});

it("批改任务里看不出原因的上游报错，用 AI 调用记录里带状态码的那条", async () => {
  jobs = [job(10, { error: "Server Overloaded" })];
  gradingRuns = [{ model: "deepseek-v4-pro", error: "Server Overloaded (HTTP 503)", metadata: { submissionId: "sub-10" } }];
  expect((await find("grading"))?.incident).toMatchObject({ reasons: [{ reason: "provider", signature: "HTTP 503" }] });
});

it("只查最近 24 小时，只取需要的字段，不取作答摘要", async () => {
  await getFeatureHealth({ now: NOW });
  for (const [args] of fn(prisma.aiRun.findMany).mock.calls) {
    expect(args.where.createdAt).toEqual({ gte: ago(24 * 60) });
    expect(args.select.summary).toBeUndefined();
  }
  expect(fn(prisma.asyncJob.findMany).mock.calls[0][0].select).not.toHaveProperty("input");
});

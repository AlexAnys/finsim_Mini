import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ prisma: {
  aiRun: { findMany: vi.fn(), findFirst: vi.fn() },
  asyncJob: { findMany: vi.fn() },
  submission: { findMany: vi.fn() },
  usageEvent: { findMany: vi.fn(), create: vi.fn() },
} }));
vi.mock("@/lib/services/stats-check.service", () => ({ hourlyStatsCheck: vi.fn() }));

import { prisma } from "@/lib/db/prisma";
import { handleServiceError } from "@/lib/api-utils";
import { classifyFailure, detectIncidents, failureSignature, functionOfRun, getFeatureHealth, type Outcome } from "@/lib/services/feature-health.service";
import { clearServerFailures, listServerFailures, recordFailure, recordServerFailure, routeFromStack } from "@/lib/services/server-failure-log";
import { hourlyStatsCheck } from "@/lib/services/stats-check.service";

const NOW = new Date("2026-12-22T06:00:00Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const fn = (f: unknown) => f as ReturnType<typeof vi.fn>;

type Run = { feature: string; status: string; createdAt: Date; userId: string; model: string; error: string | null; metadata: unknown };
type Job = { id: string; type: string; status: string; completedAt: Date; entityId: string | null; createdBy?: string; error: string | null };
let runs: Run[];
let gradingRuns: Array<{ model: string; error: string; metadata: unknown }>;
let jobs: Job[];
let failures: Array<{ feature: string; userId: string | null; role?: string | null; metadata: unknown; createdAt: Date }>;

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
  runs = []; gradingRuns = []; jobs = []; failures = [];
  fn(prisma.usageEvent.findMany).mockImplementation(async () => failures);
  fn(prisma.usageEvent.create).mockRejectedValue(new Error("P1001")); // 写不进库的，从内存里补
  fn(hourlyStatsCheck).mockResolvedValue({ at: NOW, checked: 5, wrong: [], complete: true });
  fn(prisma.aiRun.findMany).mockImplementation(async (args) => (args.where.status === "failed" ? gradingRuns : runs));
  fn(prisma.asyncJob.findMany).mockImplementation(async ({ where }) =>
    jobs.filter((j) => j.completedAt >= where.completedAt.gte && (where.status !== "failed" || j.status === "failed")));
  fn(prisma.submission.findMany).mockImplementation(async ({ where }) =>
    where.status === "graded" ? [] : [{ id: "sub-x", studentId: "s1", taskId: "task-1", taskInstanceId: "ti-1", submittedAt: ago(60) }]);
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

  it("一个人同时发起几次调用，各自的备用模型都答上了，不算失败", async () => {
    const at = (seconds: number, over: Partial<Run>) => run(10 - seconds / 60, { userId: "t", feature: "quizDraft", ...over });
    runs = [
      ...[0, 1, 2, 3].map((n) => at(n, {})),
      ...[4, 5, 6, 7].map((n) => at(n, { status: "succeeded", error: null, metadata: { fallback: true } })),
    ];
    expect((await find("task_draft"))?.incident).toBeNull();
  });

  it("学生说到一半关掉页面，留下的「卡住」不算；普通调用卡住照算", async () => {
    const stuck = (minutes: number, metadata: unknown) => run(minutes, { error: "STUCK_TIMEOUT_GAVE_UP", metadata });
    runs = [30, 20, 10].map((m) => stuck(m, { streaming: true }));
    expect(await find("chat")).toBeUndefined();
    runs = [30, 20, 10].map((m) => stuck(m, {}));
    expect((await find("chat"))?.incident).toMatchObject({ reasons: [{ reason: "stuck" }] });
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
    expect(fn(prisma.submission.findMany).mock.calls[0][0].where).toEqual({ id: { in: ["sub-10"] }, deletedAt: null, status: { not: "graded" } });
  });

  it("两次检查之间批改坏了又好、好了又坏，每一份没批成的都要算上", async () => {
    const good = (from: number) => Array.from({ length: 9 }, (_, i) => job(from - i, { status: "succeeded", error: null }));
    jobs = [job(100), ...good(90), job(60), ...good(50)];
    expect((await find("grading"))?.incident).toMatchObject({ startedAt: ago(100).toISOString(), failures: 2, affected: 2, recoveredAt: ago(50).toISOString() });
    expect(fn(prisma.submission.findMany).mock.calls[0][0].where.id).toEqual({ in: ["sub-100", "sub-60"] });
  });

  it("前几天没批成、现在还没有成绩的，也要说出来，不因为过了 24 小时就不算", async () => {
    const DAY = 24 * 60;
    jobs = [job(15 * DAY), job(3 * DAY), job(2 * DAY), job(10, { status: "succeeded", error: null })];
    expect(await find("grading")).toMatchObject({ incident: null, lastSuccessAt: ago(10).toISOString(), ungraded: 1 });
    expect(fn(prisma.submission.findMany).mock.calls[0][0].where.id).toEqual({ in: [`sub-${3 * DAY}`, `sub-${2 * DAY}`] });
    runs = [ok(5)];
    expect(await find("chat")).not.toHaveProperty("ungraded");
  });

  it("没批成的那份，同一个学生在同一个任务里后来重交并且出了分，就不再算没有成绩", async () => {
    const DAY = 24 * 60;
    jobs = [job(3 * DAY, { entityId: "sub-a" }), job(2 * DAY, { entityId: "sub-b" }), job(2 * DAY - 1, { entityId: "sub-c" }), job(2 * DAY - 2, { entityId: "sub-d" }), job(10, { status: "succeeded", error: null })];
    const waiting = [
      { id: "sub-a", studentId: "s1", taskId: "task-1", taskInstanceId: "ti-1", submittedAt: ago(3 * DAY + 5) }, // 后来重交，出分了
      { id: "sub-b", studentId: "s2", taskId: "task-1", taskInstanceId: "ti-1", submittedAt: ago(2 * DAY + 5) }, // 只有更早的一份有分
      { id: "sub-c", studentId: "s3", taskId: "task-1", taskInstanceId: "ti-1", submittedAt: ago(2 * DAY + 4) }, // 重交的那份标了已批改却没有有效分数
      { id: "sub-d", studentId: "s4", taskId: "task-1", taskInstanceId: null, submittedAt: ago(2 * DAY + 3) },   // 出分的是另一个任务
    ];
    const graded = [
      { studentId: "s1", taskId: "task-1", taskInstanceId: "ti-1", submittedAt: ago(2 * DAY), score: 80, maxScore: 100 },
      { studentId: "s2", taskId: "task-1", taskInstanceId: "ti-1", submittedAt: ago(5 * DAY), score: 90, maxScore: 100 },
      { studentId: "s3", taskId: "task-1", taskInstanceId: "ti-1", submittedAt: ago(DAY), score: null, maxScore: 100 },
      { studentId: "s4", taskId: "task-2", taskInstanceId: null, submittedAt: ago(DAY), score: 70, maxScore: 100 },
    ];
    fn(prisma.submission.findMany).mockImplementation(async ({ where }) => (where.status === "graded" ? graded : waiting));
    expect(await find("grading")).toMatchObject({ incident: null, ungraded: 3 });
    const [first, second] = fn(prisma.submission.findMany).mock.calls.map((call) => call[0]);
    expect(first.where).toEqual({ id: { in: ["sub-a", "sub-b", "sub-c", "sub-d"] }, deletedAt: null, status: { not: "graded" } });
    expect(second.where).toMatchObject({ deletedAt: null, status: "graded" });
    expect(second.where).toMatchObject({ taskId: { in: ["task-1"] }, studentId: { in: ["s1", "s2", "s3", "s4"] } });
    expect(Object.keys(second.select).sort()).toEqual(["maxScore", "score", "studentId", "submittedAt", "taskId", "taskInstanceId"]);
  });

  it("没批成的后来都有成绩了，就是 0 份，也不再查重交", async () => {
    jobs = [job(2 * 24 * 60), job(10, { status: "succeeded", error: null })];
    fn(prisma.submission.findMany).mockResolvedValue([]);
    expect(await find("grading")).toMatchObject({ ungraded: 0 });
    expect(fn(prisma.submission.findMany).mock.calls.every((call) => call[0].where.status !== "graded")).toBe(true);
  });

  it("测验批改只留下「没批完」时，从那份作业的 AI 调用里找真正原因", async () => {
    jobs = [job(10, { error: "QUIZ_GRADING_INCOMPLETE" })];
    gradingRuns = [{ model: "deepseek-v4-flash", error: "Insufficient Balance", metadata: { submissionId: "sub-10" } }];
    expect((await find("grading"))?.incident).toMatchObject({ reasons: [{ reason: "quota" }], models: ["deepseek-v4-flash"] });
  });
});

describe("一次失败只记在一个功能上", () => {
  it.each([
    ["simulation", {}, "chat"],
    ["simulation", { probe: "test-connection" }, null],
    ["studyBuddyReply", { studyBuddyPostId: "p" }, "buddy"],
    ["studyBuddyReply", { streaming: true }, null],
    ["taskDraft", {}, "task_draft"],
    ["taskDraft", { sourceId: "s" }, "import"],
    ["importParse", {}, "import"],
    ["questionAnalysis", { tool: "questionBank" }, "import"],
    ["questionAnalysis", { tool: "workAssistant" }, "prep_tools"],
    ["questionAnalysis", {}, null],
    ["examCheck", { tool: "workAssistant" }, "prep_tools"],
    ["weeklyInsight", null, "insights"],
    ["evaluation", {}, null],
  ])("%s %j → %s", (feature, metadata, key) => {
    expect(functionOfRun({ feature, metadata })).toBe(key);
  });

  it("对话里的提示失败，不算学习伙伴出事；提示成功也盖不住学习伙伴真的坏了", async () => {
    const hint = (minutes: number, status: string) => run(minutes, { feature: "studyBuddyReply", status });
    const reply = (minutes: number) => run(minutes, { feature: "studyBuddyReply", metadata: { studyBuddyPostId: "p" } });
    runs = [hint(30, "failed"), hint(20, "failed"), hint(10, "failed")];
    expect(await find("buddy")).toBeUndefined();
    runs = [reply(40), hint(35, "succeeded"), reply(30), hint(25, "succeeded"), reply(20)];
    expect((await find("buddy"))?.incident).toMatchObject({ failures: 3 });
  });

  it("AI 备课工具的任务会把 AI 失败接住、照样标成功，要看 AI 调用", async () => {
    runs = [30, 20, 10].map((m) => run(m, { feature: "lessonPolish", error: "Insufficient Balance", metadata: { tool: "workAssistant" } }));
    jobs = [30, 20, 10].map((m) => job(m, { type: "ai_work_assistant", status: "succeeded", error: null }));
    expect((await find("prep_tools"))?.incident).toMatchObject({ failures: 3, reasons: [{ reason: "quota" }] });
  });

  it("读一份素材连着调 3 次 AI，只算一次操作", async () => {
    const read = (minutes: number, sourceId: string) => run(minutes, { feature: "taskDraft", metadata: { sourceId } });
    runs = [read(12, "a"), read(11, "a"), read(10, "a")];
    expect(await find("task_draft")).toBeUndefined();
    expect((await find("import"))?.incident).toBeNull();
    runs = [read(30, "a"), read(29, "a"), read(20, "b"), read(10, "c")];
    expect((await find("import"))?.incident).toMatchObject({ failures: 3, affected: 3, unit: "次操作" });
  });

  it("导入任务只看程序出错和卡住：扫描件读不出字是给老师的提示，不算功能坏了", async () => {
    const three = (error: string) => [30, 20, 10].map((m) => job(m, { type: "knowledge_source_ingest", error }));
    jobs = [...three("DOCUMENT_OCR_REQUIRED"), ...three("未从所选素材中识别到可导入题目，请检查素材内容或改用手动添加")];
    expect(await find("import")).toBeUndefined();
    jobs = three("STUCK_TIMEOUT_GAVE_UP");
    expect((await find("import"))?.incident).toMatchObject({ failures: 3, reasons: [{ reason: "stuck" }] });
  });

  it("导入任务不用 AI 也能成功：中间有成功就不算连续失败，后来都成功就算恢复", async () => {
    const parse = (minutes: number, error: string | null) => job(minutes, { type: "task_import_parse", status: error ? "failed" : "succeeded", error });
    const broken = [70, 60, 50].map((m) => parse(m, "TypeError"));
    jobs = [broken[0], parse(65, null), broken[1], parse(55, null), broken[2]];
    expect((await find("import"))?.incident).toBeNull();
    jobs = broken;
    expect((await find("import"))?.incident).toMatchObject({ failures: 3, recoveredAt: null });
    jobs = [...broken, ...Array.from({ length: 8 }, (_, i) => parse(40 - i, null))];
    expect((await find("import"))?.incident).toMatchObject({ failures: 3, recoveredAt: ago(40).toISOString() });
  });

  it("AI 失败和任务自己出错都看：任务标成功盖不住 AI 的失败，两边都坏就一起说", async () => {
    const parsed = (minutes: number) => job(minutes, { type: "task_import_parse", status: "succeeded", error: null });
    runs = [30, 20, 10].map((m) => run(m, { feature: "importParse", error: "Insufficient Balance" }));
    jobs = [29, 19, 9].map(parsed);
    expect(await find("import")).toMatchObject({ lastSuccessAt: null, incident: { failures: 3, recoveredAt: null, reasons: [{ reason: "quota" }] } });
    jobs = [28, 18, 8].map((m) => job(m, { type: "task_import_parse", error: "TypeError" }));
    expect((await find("import"))?.incident).toMatchObject({ failures: 6, startedAt: ago(30).toISOString(), lastFailureAt: ago(8).toISOString() });
  });
});

describe("恢复", () => {
  const fails = [run(300), run(290), run(280)];
  it("没到开单的失败也报最近一次的时间，已经开着的单子要靠它", async () => {
    runs = [run(60, { status: "succeeded", error: null }), run(30)];
    expect(await find("chat")).toMatchObject({ incident: null, lastSuccessAt: ago(60).toISOString(), lastFailureAt: ago(30).toISOString() });
  });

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

  it("数据库写不进去时，从内存里补；同一个功能 1 小时内 3 次才报，分散的不报", async () => {
    vi.useFakeTimers();
    const stack = "at POST (/app/.next/server/app/api/submissions/route.js:1:1)";
    const at = (minutes: number) => { vi.setSystemTime(ago(minutes)); recordServerFailure(new TypeError("x"), { feature: "submit" }, stack); };
    at(300); at(200); at(20); at(15);
    expect(await find("feature:submit")).toMatchObject({ incident: null, lastFailureAt: ago(15).toISOString() }); // 已经开着的单子要靠它知道还没安静
    at(10);
    expect(await find("feature:submit")).toMatchObject({
      name: "学生交卷", kind: "page", incident: { failures: 3, affected: null, reasons: [{ reason: "code", signature: "TypeError", count: 3 }], routes: ["/api/submissions"] },
    });
    vi.useRealTimers();
  });
});

describe("页面崩掉、接口报错（存在使用记录表里，重启不丢）", () => {
  const failed = (minutes: number, over: Partial<{ feature: string; userId: string | null; code: string; route: string; source: string }> = {}) => ({
    feature: over.feature ?? "gradebook", userId: over.userId === undefined ? `t-${minutes}` : over.userId, createdAt: ago(minutes),
    metadata: { source: over.source ?? "page", code: over.code ?? "TypeError", route: over.route ?? "page:gradebook" },
  });

  it("同一个功能的接口和页面算在一起：1 小时内 3 次就报，说出几个人、在哪里", async () => {
    failures = [failed(50, { route: "/api/lms/gradebook", source: "api" }), failed(30), failed(10, { userId: "t-50" })];
    expect(await find("feature:gradebook")).toMatchObject({
      kind: "page", incident: { failures: 3, affected: 2, unit: "人", routes: ["/api/lms/gradebook", "page:gradebook"], recoveredAt: null },
    });
  });

  it("出错的位置给修的人看：只要正在运行的这一版的；不像「文件:行:列」的不放出去", async () => {
    vi.stubEnv("APP_GIT_SHA", "b".repeat(40));
    const at = (minutes: number, place: string, build = "b".repeat(12)) =>
      ({ ...failed(minutes), metadata: { source: "api", code: "TypeError", route: "/api/lms/gradebook", place, build } });
    failures = [at(40, "chunks/1.js:1:1", "a".repeat(12)), at(30, "chunks/6149.js:404:40892 app/api/lms/gradebook/route.js:1:2"), at(20, "chunks/6149.js:404:40892"), at(10, "张三的作答 student@x.cn")];
    expect((await find("feature:gradebook"))?.incident?.places).toEqual(["chunks/6149.js:404:40892", "app/api/lms/gradebook/route.js:1:2"]);
    vi.unstubAllEnvs();
  });

  it("分散在一天里，满 5 次也报；4 次不报", async () => {
    failures = [600, 480, 360, 240].map((m) => failed(m));
    expect((await find("feature:gradebook"))?.incident).toBeNull();
    failures.push(failed(120));
    expect((await find("feature:gradebook"))?.incident).toMatchObject({ failures: 5 });
  });

  it("批改接口错一两次不报：一次就算的，只有自动重批 3 次都没成的作业", async () => {
    failures = [failed(30, { feature: "grading", route: "/api/submissions/[id]/grade" }), failed(20, { feature: "grading", route: "/api/submissions/[id]/release" })];
    expect((await find("feature:grading"))?.incident).toBeNull();
    failures.push(failed(10, { feature: "grading", route: "/api/submissions/[id]/grade" }));
    expect((await find("feature:grading"))?.incident).toMatchObject({ failures: 3 });
  });

  it("只有一个学生的浏览器报错不开单；两个学生，或者一个老师，就开", async () => {
    const crash = (role: string, users: string[]) => users.map((userId, i) => ({ ...failed(50 - i * 12, { userId }), role }));
    failures = crash("student", ["s1", "s1", "s1", "s1"]);
    expect((await find("feature:gradebook"))?.incident).toBeNull();
    failures = crash("student", ["s1", "s1", "s2"]);
    expect((await find("feature:gradebook"))?.incident).toMatchObject({ failures: 3, affected: 2 });
    failures = crash("teacher", ["t1", "t1", "t1"]);
    expect((await find("feature:gradebook"))?.incident).toMatchObject({ failures: 3, affected: 1 });
  });

  describe("浏览器报来的失败谁都能伪造：同一个人在同一个功能上 10 分钟内只算一次", () => {
    const browser = (minutes: number, userId: string, role: string, over: Partial<{ feature: string; source: string; code: string }> = {}) => ({
      feature: over.feature ?? "gradebook", userId, role, createdAt: ago(minutes),
      metadata: { source: over.source ?? "page", code: over.code ?? "TypeError", route: `page:${over.feature ?? "gradebook"}` },
    });

    it("一个老师账号 10 分钟内换 3 种错误、换 page 和 script 报，不开单", async () => {
      failures = [browser(12, "t1", "teacher"), browser(8, "t1", "teacher", { source: "script", code: "RangeError" }), browser(3, "t1", "teacher", { code: "ChunkLoadError" })];
      expect(await find("feature:gradebook")).toMatchObject({ incident: null, lastFailureAt: ago(12).toISOString() });
    });

    it("一个老师过一会儿又来试、还是打不开，第三次就开单", async () => {
      failures = [45, 30].flatMap((m) => [browser(m, "t1", "teacher"), browser(m - 2, "t1", "teacher", { code: "RangeError" })]);
      expect((await find("feature:gradebook"))?.incident).toBeNull();
      failures.push(browser(10, "t1", "teacher"));
      expect((await find("feature:gradebook"))?.incident).toMatchObject({ failures: 3, affected: 1, startedAt: ago(45).toISOString(), lastFailureAt: ago(10).toISOString() });
    });

    it("不同的人各算各的：3 个人 10 分钟内各报一次照旧开单；同一个人在别的功能上也另算", async () => {
      failures = [browser(12, "t1", "teacher"), browser(8, "s1", "student"), browser(3, "s2", "student")];
      expect((await find("feature:gradebook"))?.incident).toMatchObject({ failures: 3, affected: 3 });
      failures = [browser(12, "t1", "teacher"), browser(8, "t1", "teacher", { feature: "quiz" }), browser(3, "t1", "teacher", { feature: "quiz", code: "RangeError" })];
      expect(await find("feature:gradebook")).toMatchObject({ incident: null, lastFailureAt: ago(12).toISOString() });
      expect(await find("feature:quiz")).toMatchObject({ incident: null, lastFailureAt: ago(8).toISOString() });
    });

    it("服务器自己记下的接口失败不受影响：同一个人 1 小时内 3 次照旧开单", async () => {
      failures = [12, 8, 3].map((m) => browser(m, "t1", "teacher", { source: "api" }));
      expect((await find("feature:gradebook"))?.incident).toMatchObject({ failures: 3, affected: 1 });
      failures = [browser(12, "t1", "teacher"), browser(8, "t1", "teacher", { source: "render" }), browser(3, "t1", "teacher", { source: "api" })];
      expect((await find("feature:gradebook"))?.incident).toMatchObject({ failures: 3, affected: 1 });
    });

    it("数据库写不进去、从内存里补的浏览器报错也一样", async () => {
      vi.useFakeTimers();
      for (const minutes of [12, 8, 3]) {
        vi.setSystemTime(ago(minutes));
        await recordFailure({ source: "page", feature: "task_answer", route: "page:task_answer", code: `E${minutes}`, userId: "t1", role: "teacher" });
      }
      vi.setSystemTime(NOW);
      expect(await find("feature:task_answer")).toMatchObject({ incident: null, lastFailureAt: ago(12).toISOString() });
      vi.useRealTimers();
    });
  });

  it("一个接口整天报错攒下几千条，也很快算完", async () => {
    failures = Array.from({ length: 5_000 }, (_, i) => failed((i * 1_400) / 5_000));
    const started = performance.now();
    expect((await find("feature:gradebook"))?.incident?.failures).toBeGreaterThan(4_000);
    expect(performance.now() - started).toBeLessThan(500);
    expect(fn(prisma.usageEvent.findMany).mock.calls[0][0].take).toBe(5_000);
  });

  it("只查失败，不查作答和对话", async () => {
    await getFeatureHealth({ now: NOW });
    expect(fn(prisma.usageEvent.findMany).mock.calls[0][0].where).toEqual({ action: "failed", createdAt: { gte: ago(24 * 60) } });
  });
});

describe("统计数字对不上", () => {
  const wrong = (minutes: number, code = "STATS_TASK_SCORES") => ({ feature: "stats", userId: null, createdAt: ago(minutes), metadata: { source: "check", code, route: "check:stats" } });

  it("对账错一次就报，说得出是哪个数字", async () => {
    fn(hourlyStatsCheck).mockResolvedValue({ at: ago(0), checked: 20, wrong: [{ code: "STATS_TASK_SCORES", count: 2 }], complete: true });
    failures = [wrong(0)];
    expect(await find("feature:stats")).toMatchObject({
      name: "统计数字", kind: "check", incident: { failures: 1, recoveredAt: null, reasons: [{ reason: "stats_wrong", signature: "STATS_TASK_SCORES", count: 1 }] },
    });
  });

  it("后来对上了，过两小时算恢复；失败的记录过了一天，也说得出什么时候对上的", async () => {
    expect(await find("feature:stats")).toMatchObject({ kind: "check", lastSuccessAt: NOW.toISOString(), incident: null });
    failures = [wrong(180)];
    expect((await find("feature:stats"))?.incident).toMatchObject({ recoveredAt: NOW.toISOString() });
    failures = [wrong(60)];
    expect((await find("feature:stats"))?.incident).toMatchObject({ recoveredAt: null });
  });

  it("什么都没对到、或者有几项没对成，不能说恢复", async () => {
    for (const result of [{ checked: 0, complete: true }, { checked: 9, complete: false }]) {
      fn(hourlyStatsCheck).mockResolvedValue({ at: NOW, wrong: [], ...result });
      failures = [wrong(180)];
      expect((await find("feature:stats"))?.incident).toMatchObject({ recoveredAt: null });
      failures = [];
      expect(await find("feature:stats")).toBeUndefined();
    }
  });

  it("对账自己跑不起来，不影响其他功能的检查", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fn(hourlyStatsCheck).mockRejectedValue(new Error("boom"));
    runs = [run(30), run(20), run(10)];
    expect((await find("chat"))?.incident).toMatchObject({ failures: 3 });
  });
});

describe("AI 账号余额", () => {
  const answer = (body: unknown, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));
  const balance = (is_available: boolean, ...amounts: Array<[string, string]>) =>
    answer({ is_available, balance_infos: amounts.map(([currency, total_balance]) => ({ currency, total_balance })) });
  beforeEach(() => { vi.stubEnv("DEEPSEEK_API_KEY", "sk-test"); vi.stubEnv("DEEPSEEK_BASE_URL", "https://api.deepseek.com/v1"); });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it.each<[string, Parameters<typeof balance>]>([
    ["人民币不够两周", [true, ["CNY", "43.21"]]],
    ["美元不够两周", [true, ["USD", "4.32"]]],
    ["两种都不够", [true, ["CNY", "43.21"], ["USD", "0.00"]]],
    ["对方说不够用了", [false, ["CNY", "876.50"]]],
  ])("%s：开单说余额不够，不带数目", async (_, args) => {
    balance(...args);
    const found = await find("balance");
    expect(found).toMatchObject({ lastSuccessAt: null, incident: { recoveredAt: null, reasons: [{ reason: "quota", signature: "" }] } });
    expect(JSON.stringify(found)).not.toMatch(/43|4\.32|876|CNY|USD/);
    expect(fetch).toHaveBeenCalledWith(new URL("https://api.deepseek.com/user/balance"), expect.objectContaining({ headers: { Authorization: "Bearer sk-test" } }));
  });

  it("够用，或者有一种货币够用：不算出事，充值后靠它关单", async () => {
    balance(true, ["CNY", "0.00"], ["USD", "87.65"]);
    expect(await find("balance")).toMatchObject({ lastSuccessAt: NOW.toISOString(), incident: null });
  });

  it("问不到余额就跳过，别的功能照查", async () => {
    runs = [run(30), run(20), run(10)];
    for (const [body, status] of [[{ error: "x" }, 401], [{ error: "x" }, 200], ["不是对象", 200], [{ is_available: true, balance_infos: [] }, 200], [{ is_available: false, balance_infos: [{}] }, 500]] as const) {
      answer(body, status);
      expect(await find("balance")).toBeUndefined();
    }
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("fetch failed")));
    expect(await find("balance")).toBeUndefined();
    expect((await find("chat"))?.incident).toMatchObject({ failures: 3 });
    vi.stubEnv("DEEPSEEK_API_KEY", "");
    vi.mocked(fetch).mockClear();
    expect(await find("balance")).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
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
    ["Too many requests. Your current concurrency is 11, which exceeds your concurrency limit of 10 based on your remaining balance. (HTTP 429)", "quota", "HTTP 429"],
    ["fetch failed: ECONNRESET", "provider", "ECONNRESET"],
    ["Controlled upstream failure 503", "provider", "HTTP 503"],
    ["AI_PROVIDER_NOT_CONFIGURED: deepseek", "not_configured", "AI_PROVIDER_NOT_CONFIGURED"],
    ["STUCK_TIMEOUT_GAVE_UP", "stuck", "STUCK_TIMEOUT_GAVE_UP"],
    ["AI_EVIDENCE_INVALID", "evidence", "AI_EVIDENCE_INVALID"],
    ["MISSING_SIMULATION_DATA", "missing_data", "MISSING_SIMULATION_DATA"],
    ["ATTACHMENT_EXTRACTION_INCOMPLETE", "attachment", "ATTACHMENT_EXTRACTION_INCOMPLETE"],
    ["P2024", "database", "P2024"],
    ["UPSTREAM_FETCH_FAILED", "provider", "UPSTREAM_FETCH_FAILED"],
    ["UPSTREAM_HTTP_503", "provider", "UPSTREAM_HTTP_503"],
    ["UPSTREAM_HTTP_401", "auth", "UPSTREAM_HTTP_401"],
    ["STATS_TASK_SCORES", "stats_wrong", "STATS_TASK_SCORES"],
    ["QuotaExceededError", "code", "QuotaExceededError"],
    ["PrismaClientInitializationError", "database", "PrismaClientInitializationError"],
    ["\nInvalid `prisma.courseKnowledgeSource.update()` invocation:\n\n\nCan't reach database server at `db:5432`", "database", ""],
    ["\nInvalid `tx.submission.update()` invocation in\n/app/x.js:7:38\n\n  4 const a = 429;\n→ 7 await tx.submission.update(", "database", ""],
    ["Transaction API error: Unable to start a transaction in the given time.", "database", ""],
    ["AI 说：Invalid `x` invocation，余额不够", "other", ""],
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
    expect(report.functions.some((f) => f.kind === "page")).toBe(true);
    for (const secret of secrets) expect(text).not.toContain(secret);
  });
});

it("批改任务里看不出原因的上游报错，用 AI 调用记录里带状态码的那条", async () => {
  jobs = [job(10, { error: "Server Overloaded" })];
  gradingRuns = [{ model: "deepseek-v4-pro", error: "Server Overloaded (HTTP 503)", metadata: { submissionId: "sub-10" } }];
  expect((await find("grading"))?.incident).toMatchObject({ reasons: [{ reason: "provider", signature: "HTTP 503" }] });
});

it("批改没出事也说清最后一次成功记的是哪个模型，不像模型名的不写；没人交就没有这一项", async () => {
  expect(await find("grading")).toBeUndefined();
  jobs = [job(30, { status: "succeeded", error: null })];
  fn(prisma.aiRun.findFirst).mockResolvedValueOnce({ model: "deepseek-flash" }).mockResolvedValueOnce({ model: "老师 乱填的" });
  expect(await find("grading")).toMatchObject({ lastSuccessAt: ago(30).toISOString(), lastFailureAt: null, model: "deepseek-flash", incident: null });
  expect(fn(prisma.aiRun.findFirst).mock.calls[0][0]).toMatchObject({ where: { status: "succeeded", createdAt: { gte: ago(24 * 60) } }, orderBy: { createdAt: "desc" } });
  expect(await find("grading")).toMatchObject({ model: null });
});

it("只查最近 24 小时，只取需要的字段，不取作答摘要", async () => {
  await getFeatureHealth({ now: NOW });
  for (const [args] of fn(prisma.aiRun.findMany).mock.calls) {
    expect(args.where.createdAt).toEqual({ gte: ago(24 * 60) });
    expect(args.select.summary).toBeUndefined();
  }
  expect(fn(prisma.asyncJob.findMany).mock.calls[0][0].select).not.toHaveProperty("input");
});

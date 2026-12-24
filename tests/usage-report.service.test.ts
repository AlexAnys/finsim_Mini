import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * 功能使用汇总：按功能数人数和次数（不含姓名）、AI 按用途、反馈按页面归到功能、目录外的旧记录单列。
 */

const prismaMock = {
  usageEvent: { groupBy: vi.fn() },
  aiRun: { groupBy: vi.fn(), findMany: vi.fn() },
  taskInstance: { findMany: vi.fn() },
  feedback: { findMany: vi.fn() },
  user: { groupBy: vi.fn() },
  submission: { findMany: vi.fn() },
  quizSubmission: { findMany: vi.fn() },
  auditLog: { findMany: vi.fn() },
  aiToolSetting: { findMany: vi.fn() },
};
vi.mock("@/lib/db/prisma", () => ({ prisma: prismaMock }));

const { getUsageReport } = await import("@/lib/services/usage-report.service");

const at = (iso: string) => ({ createdAt: new Date(iso) });

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.usageEvent.groupBy.mockResolvedValue([]);
  prismaMock.aiRun.groupBy.mockResolvedValue([]);
  prismaMock.feedback.findMany.mockResolvedValue([]);
  prismaMock.user.groupBy.mockResolvedValue([]);
  prismaMock.submission.findMany.mockResolvedValue([]);
  prismaMock.quizSubmission.findMany.mockResolvedValue([]);
  prismaMock.auditLog.findMany.mockResolvedValue([]);
  prismaMock.aiRun.findMany.mockResolvedValue([]);
  prismaMock.taskInstance.findMany.mockResolvedValue([]);
  prismaMock.aiToolSetting.findMany.mockResolvedValue([]);
  for (const key of ["DEEPSEEK_API_KEY", "DEEPSEEK_MODEL", "AI_EVALUATION_MODEL", "AI_EVALUATION_PROVIDER", "AI_PROVIDER"]) delete process.env[key];
});

describe("getUsageReport", () => {
  it("按功能数不同的人、打开次数和动作次数，记最近一次", async () => {
    prismaMock.usageEvent.groupBy.mockResolvedValue([
      { feature: "grading", action: "open", role: "teacher", userId: "t1", _count: { _all: 3 }, _max: at("2026-12-06T01:00:00Z") },
      { feature: "grading", action: "open", role: "teacher", userId: "t2", _count: { _all: 1 }, _max: at("2026-12-06T05:00:00Z") },
      { feature: "grading", action: "open", role: "admin", userId: "a1", _count: { _all: 1 }, _max: at("2026-12-05T05:00:00Z") },
      { feature: "remind", action: "send", role: "teacher", userId: "t1", _count: { _all: 2 }, _max: at("2026-12-06T02:00:00Z") },
      { feature: "quiz", action: "open", role: "student", userId: "s1", _count: { _all: 2 }, _max: at("2026-12-06T03:00:00Z") },
      { feature: "quiz", action: "submit", role: "student", userId: "s1", _count: { _all: 1 }, _max: at("2026-12-06T03:30:00Z") },
      { feature: "old_feature", action: "open", role: "student", userId: "s1", _count: { _all: 4 }, _max: at("2026-12-01T00:00:00Z") },
    ]);
    const report = await getUsageReport({ days: 14, now: new Date("2026-12-07T00:00:00Z") });
    const grading = report.features.find((f) => f.key === "grading")!;
    expect(grading.people).toEqual({ student: 0, teacher: 2, admin: 1, total: 3 });
    expect(grading.opens).toBe(5);
    expect(grading.lastAt).toBe("2026-12-06T05:00:00.000Z");
    const remind = report.features.find((f) => f.key === "remind")!;
    expect(remind.actions).toEqual({ send: 2 });
    expect(remind.actionLabels.send).toBe("催交");
    const quiz = report.features.find((f) => f.key === "quiz")!;
    expect(quiz).toMatchObject({ opens: 2, actions: { submit: 1 }, people: { student: 1, total: 1 } });
    expect(report.totals.people).toEqual({ student: 1, teacher: 2, admin: 1 });
    expect(report.totals.events).toBe(14);
    expect(report.unknownFeatures).toEqual([{ feature: "old_feature", events: 4 }]);
    // 目录里的每个功能都有一行，没人用的是 0
    expect(report.features.find((f) => f.key === "admin_audit")?.people.total).toBe(0);
    // 不出现任何姓名、账号
    expect(JSON.stringify(report)).not.toMatch(/"(t1|t2|a1|s1)"/);
  });

  it("统计范围按天数往前推", async () => {
    await getUsageReport({ days: 7, now: new Date("2026-12-07T00:00:00Z") });
    const where = prismaMock.usageEvent.groupBy.mock.calls[0][0].where;
    expect(where.createdAt.gte.toISOString()).toBe("2026-11-30T00:00:00.000Z");
    expect(where.createdAt.lte.toISOString()).toBe("2026-12-07T00:00:00.000Z");
  });

  it("AI 按用途汇总调用、失败、人数和费用，并写明用在哪些功能", async () => {
    prismaMock.aiRun.groupBy
      .mockResolvedValueOnce([
        { feature: "insights", status: "succeeded", _count: { _all: 4 }, _sum: { costEstUSD: "0.012" } },
        { feature: "insights", status: "failed", _count: { _all: 1 }, _sum: { costEstUSD: null } },
        { feature: "simulation", status: "succeeded", _count: { _all: 9 }, _sum: { costEstUSD: "0.05" } },
      ])
      .mockResolvedValueOnce([
        { feature: "insights", userId: "t1" },
        { feature: "simulation", userId: "s1" },
        { feature: "simulation", userId: "s2" },
      ]);
    const report = await getUsageReport({ days: 14 });
    expect(report.ai[0]).toMatchObject({ feature: "simulation", calls: 9, failed: 0, people: 2, costUSD: 0.05, usedBy: ["模拟对话"] });
    expect(report.ai[1]).toMatchObject({ feature: "insights", calls: 5, failed: 1, people: 1, costUSD: 0.012 });
    expect(report.ai[1].usedBy).toEqual(["任务 AI 洞察", "数据洞察"]);
    expect(report.totals).toMatchObject({ aiCalls: 14, aiCostUSD: 0.062 });
  });

  it("反馈按提交时的页面和角色归到功能，认不出的只算总数", async () => {
    prismaMock.feedback.findMany.mockResolvedValue([
      { pageUrl: "https://finsim.example/teacher/instances/abc?tab=analytics", userRole: "teacher" },
      { pageUrl: "/sim/xyz", userRole: "student" },
      { pageUrl: "/sim/xyz", userRole: "teacher" },
      { pageUrl: "not a url at all ::", userRole: "student" },
    ]);
    const report = await getUsageReport({ days: 14 });
    expect(report.features.find((f) => f.key === "task_overview")?.feedback).toBe(1);
    expect(report.features.find((f) => f.key === "simulation")?.feedback).toBe(1);
    expect(report.features.find((f) => f.key === "task_preview")?.feedback).toBe(1);
    expect(report.totals.feedback).toBe(4);
  });

  it("回头用：按北京时间在两个不同日子用过才算，跨动作合并", async () => {
    const row = (userId: string, action: string, first: string, last: string) => ({
      feature: "grading", action, role: "teacher", userId, _count: { _all: 1 },
      _min: { createdAt: new Date(first) }, _max: { createdAt: new Date(last) },
    });
    prismaMock.usageEvent.groupBy.mockResolvedValue([
      row("t1", "open", "2026-12-05T01:00:00Z", "2026-12-06T01:00:00Z"), // 两天
      row("t2", "open", "2026-12-05T15:00:00Z", "2026-12-05T17:00:00Z"), // 北京 12-05 23:00 与 12-06 01:00
      row("t3", "open", "2026-12-05T16:30:00Z", "2026-12-06T10:00:00Z"), // 都是北京 12-06
      row("t4", "open", "2026-12-05T02:00:00Z", "2026-12-05T02:00:00Z"),
      row("t4", "release", "2026-12-07T02:00:00Z", "2026-12-07T02:00:00Z"), // 两个动作在不同日子
    ]);
    const report = await getUsageReport({ days: 14, now: new Date("2026-12-08T00:00:00Z") });
    const grading = report.features.find((f) => f.key === "grading")!;
    expect(grading.people.total).toBe(4);
    expect(grading.returning).toBe(3);
    expect(report.features.find((f) => f.key === "admin_audit")?.returning).toBe(0);
  });

  it("注册账号按角色数，AI 记下 tokens 和有费用记录的次数", async () => {
    prismaMock.user.groupBy.mockResolvedValue([
      { role: "student", _count: { _all: 30 } },
      { role: "teacher", _count: { _all: 2 } },
    ]);
    prismaMock.aiRun.groupBy
      .mockResolvedValueOnce([
        { feature: "simulation", status: "succeeded", _count: { _all: 5, costEstUSD: 0 }, _sum: { costEstUSD: null, inputTokens: 1000, outputTokens: 200 } },
        { feature: "simulation", status: "failed", _count: { _all: 1, costEstUSD: 0 }, _sum: { costEstUSD: null, inputTokens: null, outputTokens: null } },
      ])
      .mockResolvedValueOnce([{ feature: "simulation", userId: "s1" }]);
    const report = await getUsageReport({ days: 14 });
    expect(report.accounts).toEqual({ student: 30, teacher: 2, admin: 0 });
    expect(report.ai[0]).toMatchObject({ calls: 6, failed: 1, tokens: 1200, costKnownCalls: 0, costUSD: 0 });
    expect(report.totals.aiCostKnownCalls).toBe(0);
  });

  it("任务结果按类型汇总这段时间的提交和成绩，不出现任何 id", async () => {
    const sub = (o: Record<string, unknown>) => ({
      taskType: "quiz", taskId: "task1", taskInstanceId: "ti1", status: "graded", score: null, maxScore: 100,
      submittedAt: new Date("2026-12-06T01:00:00Z"), releasedAt: null, reviewReason: null, ...o,
    });
    prismaMock.submission.findMany.mockResolvedValue([
      sub({ studentId: "s1", score: 90, releasedAt: new Date("2026-12-06T02:00:00Z") }),
      sub({ studentId: "s2", score: 40 }),
      sub({ studentId: "s2", taskInstanceId: "ti2", score: 80 }),
      sub({ studentId: "s3", status: "submitted" }),
      sub({ studentId: "s1", taskType: "simulation", taskInstanceId: "ti3", status: "failed" }),
      sub({ studentId: "s4", taskType: "simulation", taskInstanceId: "ti3", score: 70, reviewReason: "transcript_mismatch" }),
    ]);
    const report = await getUsageReport({ days: 14, now: new Date("2026-12-07T00:00:00Z") });
    const where = prismaMock.submission.findMany.mock.calls[0][0].where;
    expect(where.deletedAt).toBeNull();
    expect(where.submittedAt.gte.toISOString()).toBe("2026-11-23T00:00:00.000Z");
    expect(report.tasks.find((t) => t.taskType === "quiz")).toEqual({
      taskType: "quiz", tasks: 2, students: 3, submissions: 4, graded: 3, released: 1, needsReview: 0, failed: 0,
      gradedStudents: 3, avgPercent: 70, lowScoreStudents: 1, failedWithoutScore: 0,
    });
    expect(report.tasks.find((t) => t.taskType === "simulation")).toMatchObject({
      tasks: 1, students: 2, submissions: 2, graded: 1, needsReview: 1, failed: 1, gradedStudents: 1, avgPercent: 70,
      failedWithoutScore: 1,
    });
    expect(JSON.stringify(report.tasks)).not.toMatch(/ti[123]|s[1-4]/);
  });

  it("没有发布实例的单独提交按任务分组，不同任务不混在一起", async () => {
    const sub = (studentId: string, taskId: string, score: number) => ({
      taskType: "quiz", taskId, taskInstanceId: null, studentId, status: "graded", score, maxScore: 100,
      submittedAt: new Date("2026-12-06T01:00:00Z"), releasedAt: null, reviewReason: null,
    });
    prismaMock.submission.findMany.mockResolvedValue([sub("s1", "taskA", 40), sub("s1", "taskB", 90)]);
    const report = await getUsageReport({ days: 14, now: new Date("2026-12-07T00:00:00Z") });
    expect(report.tasks[0]).toMatchObject({ tasks: 2, students: 1, gradedStudents: 2, avgPercent: 65, lowScoreStudents: 1 });
  });

  it("批改失败后还没拿到成绩的人：重新批改成功的不算，同一人同一任务只算一次", async () => {
    const sub = (studentId: string, status: string, score: number | null, taskInstanceId = "ti1") => ({
      taskType: "simulation", taskId: "task1", taskInstanceId, studentId, status, score, maxScore: 100,
      submittedAt: new Date("2026-12-06T01:00:00Z"), releasedAt: null, reviewReason: null,
    });
    prismaMock.submission.findMany.mockResolvedValue([
      sub("s1", "failed", 0),
      sub("s1", "failed", 0),
      sub("s2", "failed", 0),
      sub("s2", "graded", 80),
      sub("s3", "graded", 90),
      sub("s1", "graded", 70, "ti2"),
    ]);
    const report = await getUsageReport({ days: 14, now: new Date("2026-12-07T00:00:00Z") });
    expect(report.tasks[0]).toMatchObject({ failed: 3, gradedStudents: 3, failedWithoutScore: 1 });
  });

  it("这段时间以前已有有效成绩、这段时间里重交又失败的人，不算还没成绩", async () => {
    const sub = (studentId: string, status: string, score: number | null, iso: string) => ({
      taskType: "simulation", taskId: "task1", taskInstanceId: "ti1", studentId, status, score, maxScore: 100,
      submittedAt: new Date(iso), releasedAt: null, reviewReason: null,
    });
    const inWindow = [sub("s1", "failed", 0, "2026-12-06T01:00:00Z"), sub("s2", "failed", 0, "2026-12-06T01:00:00Z")];
    const before = [sub("s1", "graded", 80, "2026-11-01T01:00:00Z"), sub("s2", "graded", null, "2026-11-01T01:00:00Z")];
    prismaMock.submission.findMany.mockImplementation(async (args: { where: { submittedAt: { lt?: Date } } }) =>
      args.where.submittedAt.lt ? before : inWindow,
    );
    const report = await getUsageReport({ days: 14, now: new Date("2026-12-07T00:00:00Z") });
    const earlierWhere = prismaMock.submission.findMany.mock.calls[1][0].where;
    expect(earlierWhere).toMatchObject({ studentId: { in: ["s1", "s2"] }, status: "graded", deletedAt: null });
    expect(earlierWhere.submittedAt.lt.toISOString()).toBe("2026-11-23T00:00:00.000Z");
    // s1 以前的 80 分仍有效；s2 以前那份没有有效分数，仍算没成绩。以前的成绩不进这段时间的平均分
    expect(report.tasks[0]).toMatchObject({ failed: 2, failedWithoutScore: 1, gradedStudents: 0, avgPercent: null });
  });

  it("这段时间没有批改失败时，不去查以前的成绩", async () => {
    await getUsageReport({ days: 14, now: new Date("2026-12-07T00:00:00Z") });
    expect(prismaMock.submission.findMany).toHaveBeenCalledTimes(1);
  });

  it("批改失败按原因和北京日期汇总，只出类别和次数，不带出报错原文", async () => {
    const failure = (iso: string, error: string, taskType = "simulation") => ({
      action: "ai_grading.failed", createdAt: new Date(iso), metadata: { taskType, error, actorRole: "system" },
    });
    prismaMock.auditLog.findMany.mockResolvedValue([
      failure("2026-12-05T15:00:00Z", "AI_EVIDENCE_INVALID: 评分引用无法在学生作答中找到，请重试批改"),
      failure("2026-12-05T17:00:00Z", "AI_EVIDENCE_INVALID: 评分引用无法在学生作答中找到，请重试批改"),
      failure("2026-12-06T02:00:00Z", "AI_TIMEOUT"),
      failure("2026-12-06T03:00:00Z", "Unexpected token } in JSON at position 12"),
      failure("2026-12-06T04:00:00Z", '[{"code":"invalid_type","expected":"number","path":["totalScore"]}]'),
      // zod 4 把校验问题序列化成 JSON 数组；自定义校验（总分对不上、超范围）和 too_big 都属于输出格式问题
      failure("2026-12-06T04:30:00Z", JSON.stringify([{ code: "custom", path: ["totalScore"], message: "总分与分项合计不一致" }], null, 2)),
      failure("2026-12-06T04:40:00Z", JSON.stringify([{ origin: "number", code: "too_big", maximum: 10, path: ["rubricBreakdown", 0, "score"] }], null, 2)),
      failure("2026-12-06T05:00:00Z", "MISSING_SIMULATION_DATA"),
      failure("2026-12-06T06:00:00Z", "AI_PROVIDER_NOT_CONFIGURED: qwen", "subjective"),
      failure("2026-12-06T07:00:00Z", "学生张三的作答很奇怪"),
      { action: "ai_grading.failed", createdAt: new Date("2026-12-06T08:00:00Z"), metadata: null },
    ]);
    const report = await getUsageReport({ days: 14, now: new Date("2026-12-07T00:00:00Z") });
    const where = prismaMock.auditLog.findMany.mock.calls[0][0].where;
    expect(where.action).toEqual({ in: ["ai_grading.failed", "ai_grading.complete"] });
    expect(where.createdAt.gte.toISOString()).toBe("2026-11-23T00:00:00.000Z");
    expect(report.gradingFailures.events).toBe(11);
    expect(report.gradingFailures.retried).toBe(0);
    expect(report.gradingFailures.byReason).toEqual([
      { taskType: "simulation", reason: "format", events: 4, retried: 0 },
      { taskType: "simulation", reason: "evidence", events: 2, retried: 0 },
      { taskType: "simulation", reason: "missing_data", events: 1, retried: 0 },
      { taskType: "simulation", reason: "other", events: 1, retried: 0 },
      { taskType: "simulation", reason: "timeout", events: 1, retried: 0 },
      { taskType: "subjective", reason: "provider", events: 1, retried: 0 },
      { taskType: "unknown", reason: "other", events: 1, retried: 0 },
    ]);
    // 北京时间：12-05T15:00Z 是 12-05 23:00，12-05T17:00Z 已是 12-06 01:00
    expect(report.gradingFailures.byDay).toEqual([{ day: "2026-12-05", events: 1 }, { day: "2026-12-06", events: 10 }]);
    expect(JSON.stringify(report.gradingFailures)).not.toMatch(/张三|奇怪|评分引用|qwen|totalScore|合计/);
  });

  it("AI 批改：数第一遍引用对不上而重批的次数和耗时，只出数字", async () => {
    const run = (status: string, latencyMs: number | null, metadata: Record<string, unknown> | null, model = "deepseek-v4-pro") => ({ status, latencyMs, metadata, model });
    prismaMock.aiRun.findMany.mockResolvedValue([
      run("succeeded", 20_000, { submissionId: "sub1" }, "deepseek-flash"),
      run("succeeded", 30_000, { submissionId: "sub1", evidenceRetry: true }, "deepseek-v4-flash"),
      run("succeeded", 40_000, { submissionId: "sub2" }),
      run("failed", 90_000, { submissionId: "sub3", evidenceRetry: true }),
      run("succeeded", 10_000, { submissionId: "sub4", teachingReview: true }),
      run("succeeded", null, { submissionId: "sub5" }),
      run("succeeded", 99_000, { preview: true }),
    ]);
    const report = await getUsageReport({ days: 14, now: new Date("2026-12-07T00:00:00Z") });
    const where = prismaMock.aiRun.findMany.mock.calls[0][0].where;
    expect(where.feature).toBe("evaluation");
    expect(where.createdAt.gte.toISOString()).toBe("2026-11-23T00:00:00.000Z");
    expect(report.gradingRuns).toEqual({
      // 没有 submissionId 的（老师试批）不算
      runs: 6, failed: 1, evidenceRetries: 2, teachingReviews: 1,
      // 有耗时的 5 次：10、20、30、40、90 秒；按排名取（第 3 个、第 5 个）
      seconds: { median: 30, p90: 90, max: 90 },
      // 实际调用的模型；停用的旧名和新名是同一个，合在一起数
      byModel: [{ model: "deepseek-v4-pro", runs: 4 }, { model: "deepseek-flash", runs: 2 }],
    });
    expect(JSON.stringify(report.gradingRuns)).not.toMatch(/sub[1-4]/);
  });

  it("这段时间有人交的任务按公布方式数：老师统一公布、批完自动公布、定时公布", async () => {
    const ti = (taskType: string, releaseMode: string, autoReleaseAt: Date | null) => ({ taskType, releaseMode, autoReleaseAt });
    prismaMock.taskInstance.findMany.mockResolvedValue([
      ti("simulation", "manual", null),
      ti("simulation", "manual", null),
      ti("simulation", "auto", null),
      ti("simulation", "auto", new Date("2026-12-10T00:00:00Z")),
      ti("quiz", "auto", null),
    ]);
    const report = await getUsageReport({ days: 14, now: new Date("2026-12-07T00:00:00Z") });
    const where = prismaMock.taskInstance.findMany.mock.calls[0][0].where;
    expect(where.submissions.some.deletedAt).toBeNull();
    expect(where.submissions.some.submittedAt.gte.toISOString()).toBe("2026-11-23T00:00:00.000Z");
    expect(report.releaseModes).toEqual([
      { taskType: "quiz", manual: 0, autoImmediate: 1, autoScheduled: 0 },
      { taskType: "simulation", manual: 2, autoImmediate: 1, autoScheduled: 1 },
    ]);
  });

  it("自动重批的那几次单独数，不算进批改失败（负责人 12-18：失败自动重批，三次都失败才交老师）", async () => {
    const row = (iso: string, error: string, willRetry?: boolean) => ({
      action: "ai_grading.failed", createdAt: new Date(iso), metadata: { taskType: "simulation", error, ...(willRetry === undefined ? {} : { willRetry }) },
    });
    prismaMock.auditLog.findMany.mockResolvedValue([
      row("2026-12-06T01:00:00Z", "AI_TIMEOUT", true),
      row("2026-12-06T01:03:00Z", "AI_TIMEOUT", true),
      row("2026-12-06T01:06:00Z", "AI_TIMEOUT", false),
      row("2026-12-06T02:00:00Z", "fetch failed", true),
      row("2026-12-05T02:00:00Z", "AI_EVIDENCE_INVALID: x"),
    ]);
    const report = await getUsageReport({ days: 14, now: new Date("2026-12-07T00:00:00Z") });
    expect(report.gradingFailures).toMatchObject({ events: 2, retried: 3 });
    expect(report.gradingFailures.byReason).toEqual([
      { taskType: "simulation", reason: "evidence", events: 1, retried: 0 },
      { taskType: "simulation", reason: "timeout", events: 1, retried: 2 },
      { taskType: "simulation", reason: "provider", events: 0, retried: 1 },
    ]);
    expect(report.gradingFailures.byDay).toEqual([{ day: "2026-12-05", events: 1 }, { day: "2026-12-06", events: 1 }]);
  });

  it("模拟对话批改的引用核对：按类别加总，数重问、交老师复核的份数，只出数字", async () => {
    const counts = (o: Partial<Record<string, number>>) => ({ checked: 0, exact: 0, loose: 0, client: 0, joined: 0, missing: 0, ...o });
    const done = (metadata: Record<string, unknown>) => ({ action: "ai_grading.complete", createdAt: new Date("2026-12-06T01:00:00Z"), metadata });
    prismaMock.auditLog.findMany.mockResolvedValue([
      done({ taskType: "simulation", heldForReview: false, evidenceCheck: { firstPass: counts({ checked: 3, exact: 2, loose: 1 }), retried: false, retryFailed: false, final: counts({ checked: 3, exact: 2, loose: 1 }) } }),
      done({ taskType: "simulation", heldForReview: true, evidenceCheck: { firstPass: counts({ checked: 3, exact: 1, client: 1, missing: 1 }), retried: true, retryFailed: false, final: counts({ checked: 3, exact: 2, missing: 1 }) } }),
      done({ taskType: "simulation", heldForReview: true, evidenceCheck: { firstPass: counts({ checked: 2, joined: 2 }), retried: true, retryFailed: true, final: counts({ checked: 2, joined: 2 }) } }),
      // 修复上线前的批改没有核对记录
      done({ taskType: "simulation", model: "deepseek-v4-pro" }),
      done({ taskType: "quiz", heldForReview: false }),
    ]);
    const report = await getUsageReport({ days: 14, now: new Date("2026-12-07T00:00:00Z") });
    expect(report.gradingChecks).toEqual({
      graded: 4, checked: 3, heldForReview: 2, retried: 2, retryFailed: 1,
      firstPass: { checked: 8, exact: 3, loose: 1, client: 1, joined: 2, missing: 1 },
      final: { checked: 8, exact: 4, loose: 1, client: 0, joined: 2, missing: 1 },
    });
  });

  it("批改设置：正式站默认用哪个模型和温度，老师改过的设置按组合数人数，不带老师是谁、不带补充要求原文", async () => {
    process.env.DEEPSEEK_API_KEY = "k";
    prismaMock.aiToolSetting.findMany.mockResolvedValue([
      { provider: "deepseek", model: "deepseek-v4-pro", thinking: "disabled", temperature: null, systemPromptSuffix: "" },
      { provider: "deepseek", model: "deepseek-v4-pro", thinking: "disabled", temperature: null, systemPromptSuffix: null },
      { provider: "deepseek", model: "deepseek-flash", thinking: "enabled", temperature: 0.9, systemPromptSuffix: "老师王某的私人要求" },
      { provider: "deepseek", model: "deepseek-v4-flash", thinking: "enabled", temperature: 0.9, systemPromptSuffix: "另一位" },
    ]);
    const report = await getUsageReport({ days: 14, now: new Date("2026-12-07T00:00:00Z") });
    expect(prismaMock.aiToolSetting.findMany.mock.calls[0][0].where).toEqual({ toolKey: "simulationGrading" });
    expect(report.gradingSettings.defaults).toEqual({ provider: "deepseek", model: "deepseek-v4-pro", temperature: 0.3, thinking: "disabled", timeoutSeconds: 90 });
    expect(report.gradingSettings.teacherOverrides).toEqual([
      { provider: "deepseek", model: "deepseek-v4-pro", thinking: "disabled", temperature: null, extraPrompt: false, teachers: 2 },
      { provider: "deepseek", model: "deepseek-flash", thinking: "enabled", temperature: 0.9, extraPrompt: true, teachers: 2 },
    ]);
    expect(JSON.stringify(report.gradingSettings)).not.toMatch(/王某|私人/);
  });

  it("批改服务没配置时，默认设置写 null，不让整份汇总失败", async () => {
    const report = await getUsageReport({ days: 14, now: new Date("2026-12-07T00:00:00Z") });
    expect(report.gradingSettings).toEqual({ defaults: null, teacherOverrides: [] });
  });

  describe("以前选对却记 0 分的判断题", () => {
    const AB = [{ id: "A", text: "正确" }, { id: "B", text: "错误" }];
    const question = (id: string, key: string, options: unknown = AB, type = "true_false") => ({ id, type, options, correctOptionIds: [key], points: 2 });
    const frozen = (...quizQuestions: ReturnType<typeof question>[]) => ({ taskName: "测验", taskType: "quiz", quizQuestions });
    type More = { correct?: string[]; released?: boolean; own?: unknown; published?: unknown; score?: number; maxScore?: number; evaluation?: object };
    let n = 0;
    /** 一份旧答卷：picks 里没在 correct 里的都记 0 分 */
    const hand = (studentId: string, taskId: string, live: ReturnType<typeof question>[], picks: Record<string, string>, more: More = {}) => {
      const ids = Object.keys(picks);
      const right = (id: string) => !!more.correct?.includes(id);
      return {
        id: `quiz-row-${String(++n).padStart(4, "0")}`,
        answers: ids.map((questionId) => ({ questionId, selectedOptionIds: [picks[questionId]] })),
        evaluation: { quizBreakdown: ids.map((questionId) => ({ questionId, score: right(questionId) ? 2 : 0, maxScore: 2, correct: right(questionId) })), ...more.evaluation },
        submission: {
          taskId, studentId, releasedAt: more.released ? new Date("2026-12-01T00:00:00Z") : null,
          score: more.score ?? ids.filter(right).length * 2, maxScore: more.maxScore ?? ids.length * 2,
          taskSnapshot: more.own ?? null, taskInstance: { taskSnapshot: more.published ?? null }, task: frozen(...live),
        },
      };
    };
    const count = async (...rows: ReturnType<typeof hand>[]) => {
      prismaMock.quizSubmission.findMany.mockResolvedValueOnce(rows);
      return (await getUsageReport({ days: 14, now: new Date("2026-12-24T00:00:00Z") })).misjudgedTrueFalse;
    };
    const [yes, no] = [question("q-yes", "A"), question("q-no", "B")];

    it("按份、题、人、任务数；选错的、当时判对的、不是判断题的都不算；只出数字", async () => {
      prismaMock.quizSubmission.findMany.mockResolvedValueOnce([
        hand("stu-1", "task-1", [yes, no], { "q-yes": "true", "q-no": "false" }, { released: true }),
        hand("stu-1", "task-2", [question("q-tf", "T", [{ label: "T", content: "对" }, { label: "F", content: "不对" }])], { "q-tf": "true" }),
        hand("stu-3", "task-1", [yes, no], { "q-yes": "false", "q-no": "true" }),
        hand("stu-4", "task-3", [question("q-old", "true", null)], { "q-old": "true" }, { correct: ["q-old"] }),
        hand("stu-5", "task-4", [question("q-single", "true", [{ id: "true", text: "甲" }, { id: "x", text: "乙" }], "single_choice")], { "q-single": "true" }),
      ]);
      const report = await getUsageReport({ days: 14, now: new Date("2026-12-24T00:00:00Z") });
      expect(report.misjudgedTrueFalse).toEqual({
        checked: 5, unmatched: 0, submissions: 2, questions: 3, students: 1, tasks: 2, released: 1, changedByTeacher: 0, missingPoints: 6,
      });
      expect(JSON.stringify(report)).not.toMatch(/stu-|task-\d|q-|quiz-row/);
    });

    it("只在库里挑答案是 true 或 false、已批改、没删的；一批读满就接着读下一批", async () => {
      const row = () => hand("stu-1", "task-1", [yes], { "q-yes": "true" });
      const first = Array.from({ length: 100 }, row);
      prismaMock.quizSubmission.findMany.mockResolvedValueOnce(first).mockResolvedValueOnce([row()]);
      const report = await getUsageReport({ days: 14, now: new Date("2026-12-24T00:00:00Z") });
      expect(report.misjudgedTrueFalse).toMatchObject({ checked: 101, submissions: 101, students: 1 });
      const calls = prismaMock.quizSubmission.findMany.mock.calls.map(([query]) => query.where);
      expect(calls).toHaveLength(2);
      expect(calls[0]).toEqual({
        OR: [{ answers: { array_contains: [{ selectedOptionIds: ["true"] }] } }, { answers: { array_contains: [{ selectedOptionIds: ["false"] }] } }],
        submission: { status: "graded", deletedAt: null },
      });
      expect(calls[1].id).toEqual({ gt: first[99].id });
    });

    it("题目后来改过：先用这份提交自己的那一版，再用发布时的；题号对不上就看现行的，都对不上单独数", async () => {
      const flipped = question("q-yes", "B");
      const rebuilt = question("q-new", "A");
      expect(await count(hand("s", "t", [flipped], { "q-yes": "true" }, { own: frozen(yes), published: frozen(flipped) }))).toMatchObject({ submissions: 1 });
      expect(await count(hand("s", "t", [yes], { "q-yes": "true" }, { own: frozen(flipped), published: frozen(yes) }))).toMatchObject({ submissions: 0 });
      expect(await count(hand("s", "t", [flipped], { "q-yes": "true" }, { published: frozen(yes) }))).toMatchObject({ submissions: 1 });
      expect(await count(hand("s", "t", [rebuilt], { "q-new": "true" }, { published: frozen(yes) }))).toMatchObject({ submissions: 1, unmatched: 0 });
      expect(await count(hand("s", "t", [rebuilt], { "q-yes": "true" }))).toMatchObject({ checked: 1, unmatched: 1, submissions: 0 });
    });

    it("老师可能补过分的单独数：以前手动改分不留标记，看总分和批改明细对不对得上；迟交扣分不算改过", async () => {
      const wrong = (more: More) => count(hand("s", "t", [yes, no], { "q-yes": "true", "q-no": "false" }, more));
      expect(await wrong({})).toMatchObject({ submissions: 1, changedByTeacher: 0 });
      expect(await wrong({ score: 4 })).toMatchObject({ submissions: 1, changedByTeacher: 1 });
      expect(await wrong({ score: 0, maxScore: 100 })).toMatchObject({ changedByTeacher: 1 });
      expect(await wrong({ evaluation: { gradedByTeacher: true } })).toMatchObject({ changedByTeacher: 1 });
      const late = { correct: ["q-no"], evaluation: { latePenalty: { originalScore: 2, adjustedScore: 1.6 } } };
      expect(await wrong({ ...late, score: 1.6 })).toMatchObject({ submissions: 1, changedByTeacher: 0 });
      expect(await wrong({ ...late, score: 2 })).toMatchObject({ submissions: 1, changedByTeacher: 1 });
    });
  });
});

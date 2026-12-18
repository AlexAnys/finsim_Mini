import { test, expect, api, login, mockURL, mockControl, gradeRow, createPublished } from "./fixtures";

// 新教学模式（试做功能 teaching_mode）：管理员把开关给老师，老师在一个任务上打开，学生在这个任务里对话
const composer = /^继续对话/;
const flag = "/api/admin/features/teaching_mode";
const chatCalls = async () => (await (await fetch(mockURL + "/_requests")).json()) as Array<{ body: { temperature?: number; messages?: unknown } }>;

test("a teacher with the switch turns on the new teaching mode for one task and the student chats under it", async ({ pilot, browser }) => {
  const { teacher, student, courseId, db } = pilot;
  const admin = await login(browser, "admin@finsim.edu.cn");
  const granted = await api(admin.request, "post", flag + "/grants", { email: "teacher1@finsim.edu.cn" });
  try {
    await teacher.goto("/teacher/courses/" + courseId);
    await expect(teacher.getByRole("heading", { name: pilot.prefix, exact: true })).toBeVisible();
    const show = teacher.getByRole("button", { name: "展开章节", exact: true });
    if (await show.count()) await show.first().click();
    await teacher.getByRole("button", { name: "在课前添加任务", exact: true }).click();
    const d = teacher.getByRole("dialog");
    const next = d.getByRole("button", { name: "下一步", exact: true });
    await d.getByRole("button", { name: /模拟对话/ }).click();
    await next.click();
    await d.getByLabel("任务名称").fill(pilot.prefix + "-预算访谈");
    await d.getByLabel("任务描述").fill("访谈客户的饮品开销");
    await d.getByLabel("总分").fill("10");
    await next.click();
    await d.locator("#scenario").fill("客户想每月多存一些钱");
    await d.locator("#openingLine").fill("我想每月多存点钱。");
    await d.getByPlaceholder("例如：需求分析").first().fill("需求分析");
    // 逐点评分清单：4 + 5 分加不满 10 分，下一步会被拦住
    await d.getByPlaceholder("该评分标准的详细说明…").first().fill("4分｜问清奶茶开销\n5分｜提出可行建议");
    await d.getByLabel(/试用新教学模式/).check();
    await d.getByLabel("作答模式").selectOption("assessment");
    await d.getByLabel(/角色掌握的事实/).fill("仅限角色的合成背景：问到续费才说有重复订阅");
    await d.getByRole("button", { name: "加项目", exact: true }).click();
    await d.getByLabel("账本项目1").fill("奶茶");
    await d.getByLabel("月均原额1").fill("600");
    await d.getByLabel("最低预算1").fill("200");
    await d.getByText("指定每项得分需要的证据（可选）", { exact: true }).click();
    await d.getByLabel("需求分析需要的证据").selectOption("student");
    await next.click();
    await expect(d.getByRole("alert")).toContainText("各行分数加起来等于 10 分");
    await d.getByPlaceholder("该评分标准的详细说明…").first().fill("4分｜问清奶茶开销\n6分｜提出可行建议");
    const publish = teacher.waitForResponse((r) => r.url().endsWith("/task-instances/with-task") && r.request().method() === "POST");
    await next.click();
    await d.getByRole("button", { name: "创建并发布", exact: true }).click();
    expect((await publish).ok()).toBeTruthy();
    const instance = await db.taskInstance.findFirstOrThrow({ where: { courseId } });
    const config = await db.simulationConfig.findUniqueOrThrow({ where: { taskId: instance.taskId } });
    expect(config.teachingPlan).toMatchObject({ mode: "assessment", role: "customer", ledger: [{ category: "奶茶", original: 600, minimum: 200 }], proofRules: [{ criterion: "需求分析", require: "student" }] });
    const criterion = await db.scoringCriterion.findFirstOrThrow({ where: { taskId: instance.taskId } });

    // 学生拿到的任务里没有角色事实和最低预算
    const seen = JSON.stringify(await api(student.request, "get", "/api/lms/task-instances/" + instance.id));
    expect(seen).not.toContain("仅限角色的合成背景");
    expect(seen).not.toContain("minimum");

    // 模型回答完又反问学生自己的情况：学生只看到回答
    await mockControl({ fixtures: [
      { contains: "核定事实", response: { reply: "我每月奶茶大概600元。那你自己平时每月花多少在饮品上？", mood_score: 0.3, mood_label: "犹豫", student_perf: 0.8, deviated_dimensions: [] } },
      // 评分：逐点判断，第 1 点做到（引用学生发言），第 2 点没做到
      { contains: "正分至少引用一条学生发言", response: { feedback: "问清了开销，还没给建议。", conceptTags: ["预算"], rubricBreakdown: [{ criterionId: criterion.id, comment: "问了奶茶开销", nextStep: "给出可行的削减建议", uncertain: false, decisions: [{ point: 1, met: true, sources: ["T1", "T2"] }, { point: 2, met: false, sources: [] }] }] } },
    ] });
    await student.goto("/sim/" + instance.id);
    await expect(student.getByText("模拟对话 · 考核", { exact: true })).toBeVisible();
    await expect(student.getByText("月均账本（元） · 奶茶 600 元", { exact: true })).toBeVisible();
    await expect(student.getByRole("button", { name: "学习伙伴", exact: true })).toHaveCount(0);
    await expect(student.getByRole("button", { name: "提问", exact: true })).toHaveCount(0);
    await student.getByPlaceholder(composer).fill("请问你每月奶茶花多少？");
    await student.getByRole("button", { name: /^发送/ }).click();
    await expect(student.getByText("我每月奶茶大概600元。", { exact: true })).toBeVisible();
    await expect(student.getByText(/你自己平时每月花多少/)).toHaveCount(0);
    const chat = (await chatCalls()).find((c) => JSON.stringify(c.body.messages).includes("核定事实"));
    expect(JSON.stringify(chat?.body.messages)).toContain("仅限角色的合成背景");
    expect(chat?.body.temperature).toBe(0.35);

    // 考核任务作答期间不能用学习伙伴
    const buddy = await student.request.post("/api/study-buddy/posts", { data: { taskInstanceId: instance.id, title: "求助", question: "怎么问？", mode: "socratic", anonymous: false } });
    expect(buddy.status()).toBe(403);

    // 评分：按老师写的分值逐点加分（4/10），证据带对话编号，温度 0.1，不需要复核
    await student.getByRole("button", { name: "结束对话", exact: true }).click();
    const row = await gradeRow(pilot, instance.id);
    expect(Number(row.score)).toBe(4);
    expect(row.reviewReason).toBeNull();
    const graded = await db.simulationSubmission.findUniqueOrThrow({ where: { submissionId: row.id } });
    expect(graded.evaluation).toMatchObject({ totalScore: 4, maxScore: 10, reviewReasons: [], rubricBreakdown: [{ score: 4, nextStep: "给出可行的削减建议", evidence: expect.arrayContaining([expect.objectContaining({ sourceId: "T2", role: "student" })]) }] });
    const review = (await chatCalls()).find((c) => JSON.stringify(c.body.messages).includes("正分至少引用一条学生发言"));
    expect(review?.body.temperature).toBe(0.1);
    expect(JSON.stringify(review?.body.messages)).toContain("正分必须列出以下证据：学生原话");
  } finally {
    await api(admin.request, "delete", flag + "/grants/" + granted.userId);
    await admin.context().close();
  }
});

test("without the switch a teaching plan is ignored and the dialogue stays as before", async ({ pilot }) => {
  const { student, db } = pilot;
  const instance = await createPublished(pilot, {
    taskType: "simulation",
    simulationConfig: { scenario: "客户想每月多存一些钱", openingLine: "我想每月多存点钱。", teachingPlan: { mode: "assessment", privateFacts: "不该生效的背景" } },
    scoringCriteria: [{ name: "需求分析", maxPoints: 10, order: 0 }],
  });
  const config = await db.simulationConfig.findUniqueOrThrow({ where: { taskId: instance.taskId } });
  expect(config.teachingPlan).toBeNull();
  await student.goto("/sim/" + instance.id);
  await expect(student.getByText("模拟对话", { exact: true })).toBeVisible();
  await student.getByPlaceholder(composer).fill("请问你每月奶茶花多少？");
  await student.getByRole("button", { name: /^发送/ }).click();
  await expect(student.getByText(/我希望先保留应急资金/).first()).toBeVisible();
  const calls = await chatCalls();
  expect(JSON.stringify(calls.map((c) => c.body.messages))).not.toContain("核定事实");
  expect(calls[0].body.temperature).toBe(0.9);
});

test("a teaching-mode answer whose evidence does not check out is held for the teacher instead of being scored", async ({ pilot, browser }) => {
  const { db } = pilot;
  const admin = await login(browser, "admin@finsim.edu.cn");
  const granted = await api(admin.request, "post", flag + "/grants", { email: "teacher1@finsim.edu.cn" });
  try {
    const instance = await createPublished(pilot, {
      taskType: "simulation",
      simulationConfig: { scenario: "客户想每月多存一些钱", openingLine: "我想每月多存点钱。", teachingPlan: { mode: "practice" } },
      scoringCriteria: [{ name: "需求分析", maxPoints: 10, order: 0 }],
    });
    const criterion = await db.scoringCriterion.findFirstOrThrow({ where: { taskId: instance.taskId } });
    // 两次都引用不存在的对话编号：重问一次后仍不合格，给 0 分并交老师
    await mockControl({ fixtures: [{ contains: "正分至少引用一条学生发言", response: { feedback: "很好", rubricBreakdown: [{ criterionId: criterion.id, score: 9, comment: "问得好", sources: ["T9"] }] } }] });
    await pilot.student.goto("/sim/" + instance.id);
    await pilot.student.getByPlaceholder(composer).fill("请问你每月奶茶花多少？");
    await pilot.student.getByRole("button", { name: /^发送/ }).click();
    await expect(pilot.student.getByText(/我希望先保留应急资金/).first()).toBeVisible();
    await pilot.student.getByRole("button", { name: "结束对话", exact: true }).click();
    const row = await gradeRow(pilot, instance.id);
    expect(row.score).toBeNull();
    expect(row.releasedAt).toBeNull();
    expect(row.reviewReason).toBe("AI 评分需老师复核：需求分析需老师核对（评分时拿不准或证据不全）");
    const reviews = (await chatCalls()).filter((c) => JSON.stringify(c.body.messages).includes("正分至少引用一条学生发言"));
    expect(reviews).toHaveLength(2);
    expect(JSON.stringify(reviews[1].body.messages)).toContain("只重评以下项目");
  } finally {
    await api(admin.request, "delete", flag + "/grants/" + granted.userId);
    await admin.context().close();
  }
});

test("in AI-interviewer mode the chat labels the AI as the interviewer and the student as themselves", async ({ pilot, browser }) => {
  const { student, db } = pilot;
  const admin = await login(browser, "admin@finsim.edu.cn");
  const granted = await api(admin.request, "post", flag + "/grants", { email: "teacher1@finsim.edu.cn" });
  try {
    const instance = await createPublished(pilot, {
      taskType: "simulation",
      simulationConfig: { scenario: "了解学生的消费习惯", openingLine: "你平时每月在饮品上花多少？", teachingPlan: { mode: "practice", role: "interviewer", privateFacts: "", ledger: [] } },
      scoringCriteria: [{ name: "自我陈述", maxPoints: 10, order: 0 }],
    });
    const config = await db.simulationConfig.findUniqueOrThrow({ where: { taskId: instance.taskId } });
    expect(config.teachingPlan).toMatchObject({ role: "interviewer" });
    await student.goto("/sim/" + instance.id);
    await expect(student.getByText("你平时每月在饮品上花多少？").first()).toBeVisible();
    // 对话里 AI 是访谈者、学生就是自己，不显示客户情绪
    await expect(student.getByText("访谈者", { exact: true }).first()).toBeVisible();
    await expect(student.getByText("你（理财顾问）", { exact: true })).toHaveCount(0);
  } finally {
    await api(admin.request, "delete", flag + "/grants/" + granted.userId);
    await admin.context().close();
  }
});

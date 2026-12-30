import { test, expect, api, gradeRow, createPublished, login, submitSimulation } from "./fixtures";
import { parseStoredSpendingCard } from "../../../lib/student-card/spending";

// 消费优化卡项数上下限与原话证据规则（取自 T3 02 的修正版，按主线拆小）。
const baseCard = { template: "spending_optimization", version: 1, monthlyIncome: 9000, monthlyExpense: 7400, targetSurplus: 2500, items: [] };

test("teacher sets optional item limits in the wizard; the student card starts with that many rows", async ({ pilot }) => {
  const { teacher, courseId, db } = pilot;
  await teacher.goto("/teacher/courses/" + courseId);
  await expect(teacher.getByRole("heading", { name: pilot.prefix, exact: true })).toBeVisible();
  const show = teacher.getByRole("button", { name: "展开章节", exact: true });
  if (await show.count()) await show.first().click();
  await teacher.getByRole("button", { name: "在课前添加任务", exact: true }).click();
  const d = teacher.getByRole("dialog");
  const next = d.getByRole("button", { name: "下一步", exact: true });
  await d.getByRole("button", { name: /模拟对话/ }).click();
  await next.click();
  await d.getByLabel("任务名称").fill(pilot.prefix + "-预算");
  await d.getByLabel("任务描述").fill("访谈并优化消费");
  await d.getByLabel("总分").fill("10");
  await next.click();
  await d.locator("#scenario").fill("小林要多存一些钱");
  await d.locator("#openingLine").fill("我想保留聚餐。");
  // 人设不再预填一段默认话：老师没写就不存，客户用系统当前的默认
  const more = d.getByRole("button", { name: /更多客户设置/ });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await more.click();
  await expect(d.locator("#simPersona")).toHaveValue("");
  await d.getByPlaceholder("例如：需要了解客户的风险偏好").first().fill("请核实需求");
  await d.getByPlaceholder("例如：需求分析").first().fill("方案可行性");
  await d.getByPlaceholder("该评分标准的详细说明…").first().fill("尊重客户意愿");
  await d.getByRole("switch", { name: "在这个任务里用消费优化卡" }).click();
  await expect(d.getByText(/AI 初评不单独核查整张卡片/)).toBeVisible();
  for (const value of ["9000", "7400", "2500"]) await d.getByPlaceholder("例如：" + value, { exact: true }).fill(value);
  await d.getByLabel("最少项数").selectOption("2");
  await d.getByLabel("最多项数").selectOption("1");
  await next.click();
  await expect(d.getByText("最少项数不能超过最多项数")).toBeVisible();
  await d.getByLabel("最多项数").selectOption("3");
  await next.click();
  const recipient = await db.class.findUniqueOrThrow({ where: { id: pilot.classId } });
  await expect(d.getByText(recipient.name, { exact: true })).toBeVisible();
  await expect(d.getByText(/未填写，默认两周后/)).toBeVisible();
  await expect(d.getByText(/默认由你手动公布/)).toBeVisible();
  await expect(d.getByText(/AI 初评不单独核查整张卡片/)).toBeVisible();
  const publish = teacher.waitForResponse((r) => r.url().endsWith("/task-instances/with-task") && r.request().method() === "POST");
  await d.getByRole("button", { name: "创建并发布", exact: true }).click();
  const response = await publish;
  expect(response.ok()).toBeTruthy();
  expect(response.request().postDataJSON().instance.classId).toBe(recipient.id);
  const instance = await db.taskInstance.findFirstOrThrow({ where: { courseId } });
  expect(instance.taskSnapshot).toMatchObject({ simulationConfig: { systemPrompt: null, dialogueRequirements: "请核实需求", studentCard: { minItems: 2, maxItems: 3, items: [] } } });
  // 「对话要求」是给 AI 客户的考点，页面上写着「学生看不到」
  expect(JSON.stringify(await api(pilot.student.request, "get", "/api/lms/task-instances/" + instance.id))).not.toContain("请核实需求");
  await pilot.student.goto("/sim/" + instance.id);
  await expect(pilot.student.getByLabel("删掉第 02 项")).toBeDisabled();
  await expect(pilot.student.getByRole("button", { name: "发给客户确认" })).toBeDisabled();
  await expect(pilot.student.getByText(/请填写至少 2 项不同的消费/)).toBeVisible();
  // 「引用到卡片 → 作为新的一项」也按最多 3 项：加到第 3 项后就不再提供
  const quote = pilot.student.getByRole("button", { name: "引用到卡片" }).first();
  await quote.click();
  await pilot.student.getByRole("menuitem", { name: "＋ 作为新的一项" }).click();
  await expect(pilot.student.getByLabel("第 03 项的客户原话")).toHaveValue("我想保留聚餐。");
  await quote.click();
  await expect(pilot.student.getByRole("menuitem", { name: "引用到 03 （还没写类别）" })).toBeVisible();
  await expect(pilot.student.getByRole("menuitem", { name: "＋ 作为新的一项" })).toHaveCount(0);
});

test("a minimum-item card can be sent and handed in only with enough real changes; the card reply is not quote evidence", async ({ pilot }) => {
  const { student, teacher, db } = pilot;
  const openingLine = "我想每周保留两次奶茶。";
  const instance = await createPublished(pilot, {
    taskType: "simulation", simulationConfig: { scenario: "核实客户需求并制定预算", openingLine, studentCard: { ...baseCard, minItems: 2, maxItems: 3 } },
    scoringCriteria: [{ name: "需求分析", maxPoints: 10, order: 0 }],
  });
  await student.goto("/sim/" + instance.id);
  await student.getByPlaceholder(/^继续对话/).fill("您每月主要花在哪些地方？");
  await student.getByRole("button", { name: /^发送/ }).click();
  await expect(student.getByText(/我希望先保留应急资金/).first()).toBeVisible();
  const wrapUp = student.getByText("客户没有别的问题了，没有要补充的就可以交卷");
  await expect(wrapUp).toHaveCount(0);
  const send = student.getByRole("button", { name: "发给客户确认" });
  const fill = async (n: string, name: string, before: string, after: string, saved: string) => {
    await student.getByLabel(`第 ${n} 项要优化的消费`).fill(name);
    await student.getByLabel(`第 ${n} 项原来每月金额`).fill(before);
    await student.getByLabel(`第 ${n} 项调整后每月金额`).fill(after);
    await student.getByLabel(`第 ${n} 项每月省多少`).fill(saved);
  };
  await fill("01", "奶茶", "600", "300", "300");
  // 第二项金额没变：不算调整，发不出去
  await fill("02", "服饰", "1100", "1100", "0");
  await expect(send).toBeDisabled();
  await fill("02", "服饰", "1100", "500", "600");
  // 第二项引用客户开场时说的话（访谈里真说过）
  await student.getByLabel("第 02 项的客户原话").fill(openingLine);
  for (const [label, amount] of [["每月节省", "900"], ["月结余", "2500"], ["结余率", "27.78"], ["目标缺口", "0"]]) {
    await student.getByLabel(label, { exact: true }).fill(amount);
  }
  await expect(send).toBeEnabled();
  await send.click();
  await expect(student.getByText("客户已确认", { exact: true })).toBeVisible();
  // 客户看过卡片就收尾：告诉学生可以交卷了
  await expect(wrapUp).toBeVisible();
  // 再说一句：发给客户的对话里，看过卡片的那条带着记号，客户才知道方案已经看过、自己已经收了
  const next = student.waitForRequest("**/api/ai/chat");
  await student.getByPlaceholder(/^继续对话/).fill("好的，那就先这样。");
  await student.getByRole("button", { name: /^发送/ }).click();
  const sent = (await next).postDataJSON().transcript as Array<{ role: string; text: string; handIn?: boolean; end?: boolean }>;
  expect(sent.filter((m) => m.handIn || m.end)).toEqual([expect.objectContaining({ role: "ai", text: expect.stringContaining("我看了你的消费优化卡"), handIn: true, end: true })]);
  await expect(wrapUp).toBeVisible();
  // 第一项抄客户对卡片本身的回应：这不算访谈里的原话。
  // 交卷时把卡片的发送记录删掉也没用：服务器按凭证认出哪条是对卡片的回应
  await student.getByLabel("第 01 项的客户原话").fill("奶茶夜宵每周留两次我能做到");
  // 卡片上实时显示的来源和交卷时同一口径；客户对卡片的回应下面也不给「引用到卡片」
  const source = (n: string) => student.getByLabel(`第 ${n} 项的客户原话`).locator("xpath=ancestor::label[1]");
  await expect(source("01")).toContainText("自己写的");
  await expect(source("02")).toContainText("在第 1 句找到");
  await expect(student.getByText(/我看了你的消费优化卡/).first()).toBeVisible();
  await expect(student.getByRole("button", { name: "引用到卡片" })).toHaveCount(3);
  await student.route("**/api/submissions", async (route) => {
    const body = route.request().postDataJSON();
    expect(body.studentCard.sends.length).toBe(1);
    await route.continue({ postData: JSON.stringify({ ...body, studentCard: { ...body.studentCard, sends: [] } }) });
  });
  await submitSimulation(student, db, instance.id);
  const row = await gradeRow(pilot, instance.id);
  expect(row.reviewReason).toBeNull();
  const stored = await db.simulationSubmission.findUniqueOrThrow({ where: { submissionId: row.id } });
  const card = parseStoredSpendingCard(stored.studentCard);
  expect(card?.check?.items.map((x) => x.quote.status)).toEqual(["not_found", "found"]);
  expect(card?.check?.wrongCount).toBe(0);
  const detail = await api(teacher.request, "get", "/api/submissions/" + row.id);
  expect(detail.simulationSubmission.studentCard.check.summary.surplus.status).toBe("ok");
  const path = "/api/submissions/" + row.id;
  const before = await api(student.request, "get", path);
  expect(before.simulationSubmission.studentCard.check).toBeNull();
  await api(teacher.request, "post", path + "/release", { released: true });
  const after = await api(student.request, "get", path);
  expect(after.analysisStatus).toBe("released");
  expect(after.simulationSubmission.studentCard.check).toBeNull();
  expect(after.simulationSubmission.studentCard.answer).toEqual(detail.simulationSubmission.studentCard.answer);
  expect((await api(teacher.request, "get", path)).simulationSubmission.studentCard.check).toEqual(detail.simulationSubmission.studentCard.check);
});

test("pausing the card does not block handing in the dialogue on a minimum-item task", async ({ browser, pilot }) => {
  const { student, db } = pilot;
  const instance = await createPublished(pilot, {
    taskType: "simulation", simulationConfig: { scenario: "预算访谈", openingLine: "想每月多存一些。", studentCard: { ...baseCard, minItems: 2 } },
    scoringCriteria: [{ name: "需求分析", maxPoints: 10, order: 0 }],
  });
  const admin = await login(browser, "admin@finsim.edu.cn");
  const flag = "/api/admin/features/student_card";
  await student.goto("/sim/" + instance.id);
  await student.getByLabel("第 01 项要优化的消费").fill("服饰");
  try {
    await api(admin.request, "patch", flag, { paused: true });
    await student.reload();
    await expect(student.getByRole("complementary", { name: "消费优化卡" })).toHaveCount(0);
    await student.getByPlaceholder(/^继续对话/).fill("哪些消费想先保留？");
    await student.getByRole("button", { name: /^发送/ }).click();
    await expect(student.getByText(/我希望先保留应急资金/).first()).toBeVisible();
    await submitSimulation(student, db, instance.id);
    const row = await gradeRow(pilot, instance.id);
    const saved = await db.simulationSubmission.findUniqueOrThrow({ where: { submissionId: row.id } });
    expect(parseStoredSpendingCard(saved.studentCard)?.answer.items[0].category).toBe("服饰");
  } finally {
    await api(admin.request, "patch", flag, { paused: false });
    await admin.context().close();
  }
});

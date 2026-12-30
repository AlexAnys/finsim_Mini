import { randomUUID } from "node:crypto";
import type { Locator } from "@playwright/test";
import { PHONE } from "../infra/ui-checks";
import { test, expect, api, createPublished, expectUncovered, gradeRow, login, objectiveQuestion } from "./fixtures";

// 界面收尾（产品负责人 2026-12-26「五十五」）：名字再长也看得到倒计时，平板上对话占满，手机成绩行不折，筛选弹层不出屏幕。
const LONG_NAME = "为一家三口做应急储备、子女教育金、养老和改善住房四个目标的资产配置，并说明每一笔钱为什么这样放（第二次课堂练习）";
const scoringCriteria = [{ name: "需求分析", maxPoints: 100, order: 0 }];

/** 里面每一段字都只占一行 */
async function expectOneLine(name: string, target: Locator) {
  const lines = await target.evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let most = 0;
    while (walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      most = Math.max(most, new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size);
    }
    return most;
  });
  expect.soft(lines, `${name}：占了几行`).toBe(1);
}

test("名字很长时截名字：测验倒计时、客户情绪和轮数、字数和按钮都露全", async ({ pilot }) => {
  const { student } = pilot;
  const quiz = await createPublished(pilot, { taskName: LONG_NAME, taskType: "quiz", quizConfig: { mode: "fixed", timeLimitMinutes: 30 }, quizQuestions: [objectiveQuestion("分散投资的作用？")] });
  const sim = await createPublished(pilot, { taskName: LONG_NAME, taskType: "simulation", simulationConfig: { scenario: "为客户配置应急储备", openingLine: "我想先了解风险。" }, scoringCriteria });
  const essay = await createPublished(pilot, { taskName: LONG_NAME, taskType: "subjective", subjectiveConfig: { prompt: "说明应急储备的作用" }, scoringCriteria });
  // 测验和主观题的作答页显示的是发布时的标题
  await pilot.db.taskInstance.updateMany({ where: { id: { in: [quiz.id, essay.id] } }, data: { title: LONG_NAME } });
  const bar = student.getByRole("banner");
  const text = (value: string | RegExp) => bar.getByText(value, { exact: true }).filter({ visible: true });
  for (const width of [1280, 1024]) {
    await student.setViewportSize({ width, height: 800 });
    const check = async (where: string, metas: Locator[], buttons: string[]) => {
      for (const [i, meta] of metas.entries()) {
        await expectUncovered(`${where} ${width} 第 ${i + 1} 项`, meta);
        await expectOneLine(`${where} ${width} 第 ${i + 1} 项`, meta);
      }
      for (const name of buttons) await expectUncovered(`${where} ${width}「${name}」`, bar.getByRole("button", { name, exact: true }));
    };
    await student.goto(`/tasks/${quiz.id}`);
    await check("测验", [text(/^\d\d:\d\d$/), text("剩余")], ["提交答卷"]);
    await student.goto(`/sim/${sim.id}`);
    await check("模拟", [bar.getByLabel(/^客户情绪 /), text("轮")], ["更多操作", "交卷"]);
    await student.goto(`/tasks/${essay.id}`);
    await check("主观题", [text("字")], ["存草稿", "提交"]);
  }
});

test("平板 820 宽：对话占满，学习伙伴和反馈各只有一处，切来切去写了一半的话和卡片都在", async ({ pilot }) => {
  const { student } = pilot;
  const instance = await createPublished(pilot, {
    taskType: "simulation", scoringCriteria,
    simulationConfig: { scenario: "核实客户需求并制定预算", openingLine: "想每月多存一些。", studentCard: { template: "spending_optimization", version: 1, monthlyIncome: 9000, monthlyExpense: 7400, targetSurplus: 2500, items: [], minItems: 2 } },
  });
  await student.setViewportSize({ width: 820, height: 1180 });
  await student.goto(`/sim/${instance.id}`);
  const composer = student.getByPlaceholder(/^继续对话/);
  await composer.fill("您每月主要花在");
  expect.soft((await student.getByRole("main").boundingBox())?.width, "对话区的宽度").toBe(820);
  const visible = (name: RegExp) => student.getByRole("button", { name }).filter({ visible: true });
  await expect.soft(visible(/^(学习伙伴|提问)$/)).toHaveCount(1);
  await expect.soft(visible(/^反馈$/)).toHaveCount(1);

  const category = student.getByLabel("第 01 项要优化的消费");
  await student.getByRole("button", { name: "卡片", exact: true }).click({ timeout: 5_000 });
  await category.fill("奶茶");
  await student.getByRole("button", { name: "背景", exact: true }).click();
  await expect(category).toBeHidden();
  await student.getByRole("button", { name: "对话", exact: true }).click();
  await expect(composer).toHaveValue("您每月主要花在");
  await student.getByRole("button", { name: "卡片", exact: true }).click();
  await expect(category).toHaveValue("奶茶");
});

test("手机成绩列表：类型和「已提交 · 等待公布」都只占一行，公布后的分数在右边", async ({ pilot, browser }) => {
  const { student, db } = pilot;
  // 课程名就是 pilot.prefix，四十多个字，放不下要截
  const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "fixed" }, quizQuestions: [objectiveQuestion("分散投资的作用？")] });
  const question = await db.quizQuestion.findFirstOrThrow({ where: { taskId: instance.taskId } });
  await api(student.request, "post", "/api/submissions", { requestId: randomUUID(), taskType: "quiz", taskId: instance.taskId, taskInstanceId: instance.id, answers: [{ questionId: question.id, selectedOptionIds: ["A"] }] });
  const { id } = await gradeRow(pilot, instance.id);
  const phone = await login(browser, "student1@finsim.edu.cn", PHONE);
  try {
    await phone.goto("/grades");
    const row = phone.locator(`[data-grade-row="${id}"]`);
    await expectOneLine("类型", row.getByText("测验", { exact: true }));
    await expectOneLine("状态", row.getByText("已提交 · 等待公布", { exact: true }));
    await db.submission.update({ where: { id }, data: { releasedAt: new Date() } });
    await phone.reload();
    await expectOneLine("类型", row.getByText("测验", { exact: true }));
    const score = await row.getByText("2", { exact: true }).boundingBox();
    expect(score?.x, "分数在右半边").toBeGreaterThan(PHONE.viewport.width / 2);
  } finally {
    await phone.context().close();
  }
});

test("手机上数据洞察的「详细筛选」整个在屏幕里，两边都点得到", async ({ pilot, browser }) => {
  const phone = await login(browser, "teacher1@finsim.edu.cn", PHONE);
  try {
    await phone.goto(`/teacher/analytics-v2?courseId=${pilot.courseId}`);
    await phone.getByRole("button", { name: /^详细筛选/ }).click();
    const panel = phone.getByRole("dialog");
    await expect(panel.getByText("重置筛选")).toBeVisible();
    await expect.poll(async () => {
      const box = await panel.boundingBox();
      return box && box.x >= 0 && box.x + box.width <= PHONE.viewport.width;
    }, { message: "弹层左右都在屏幕里", timeout: 3_000 }).toBe(true);
    await expectUncovered("重置筛选", panel.getByRole("button", { name: "重置筛选" }));
    await expectUncovered("后台重算", panel.getByRole("button", { name: "后台重算" }));
  } finally {
    await phone.context().close();
  }
});

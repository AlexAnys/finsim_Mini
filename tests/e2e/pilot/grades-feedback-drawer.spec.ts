import type { Page } from "@playwright/test";
import type { Prisma } from "@prisma/client";
import { test, expect, createPublished, type Pilot } from "./fixtures";

// GRADE-A: on a phone, tapping a grade pulls up a feedback drawer at once. The first screen shows the released score,
// the comment, the one dimension worth practising first with its evidence, and the other scores; the full feedback and
// the dialogue expand. Closing returns to the same filter, scroll position and row. A grade that is not released shows
// no score, comment or evidence. On a desktop the page keeps its two columns.

const CRITERIA = [
  { name: "需求了解", maxPoints: 30, order: 0 },
  { name: "风险与期限解释", maxPoints: 30, order: 1 },
  { name: "方案合理性", maxPoints: 40, order: 2 },
];
const EVIDENCE = "那我先建议留六个月生活费，剩下的都买股票基金。";

function dialogue(start: number) {
  const lines: Array<[string, string]> = [
    ["ai", "我有一笔存款，想先了解风险。"],
    ["student", "您好，方便说说收入和每月开支吗？"],
    ["ai", "每月到手一万左右，房租三千。"],
    ["student", "明白了，那应急资金要先留出来。"],
    ["ai", "应急资金留多少合适？"],
    ["student", "一般建议三到六个月生活费。"],
    ["ai", "剩下的钱怎么放？"],
    ["student", EVIDENCE],
    ["ai", "股票风险是不是太大了？我五年内可能买房。"],
  ];
  return lines.map(([role, text], i) => ({ role, text, timestamp: new Date(start + i * 60_000).toISOString() }));
}

async function seed(pilot: Pilot) {
  const { db } = pilot;
  const instance = await createPublished(pilot, {
    taskType: "simulation",
    simulationConfig: { scenario: "为客户配置应急储备与分散投资", openingLine: "我有一笔存款，想先了解风险。" },
    scoringCriteria: CRITERIA,
  });
  await db.taskInstance.update({ where: { id: instance.id }, data: { title: `${pilot.prefix}-家庭资产配置` } });
  const criteria = await db.scoringCriterion.findMany({ where: { taskId: instance.taskId }, orderBy: { order: "asc" } });
  const [c1, c2, c3] = criteria;
  const now = Date.now();
  const make = (score: number, minutesAgo: number, released: boolean, evaluation: Prisma.InputJsonObject) =>
    db.submission.create({
      data: {
        taskId: instance.taskId,
        taskInstanceId: instance.id,
        studentId: pilot.studentId,
        taskType: "simulation",
        status: "graded",
        score,
        maxScore: 100,
        submittedAt: new Date(now - minutesAgo * 60_000),
        gradedAt: new Date(now - (minutesAgo - 2) * 60_000),
        releasedAt: released ? new Date(now - (minutesAgo - 5) * 60_000) : null,
        simulationSubmission: { create: { transcript: dialogue(now - (minutesAgo + 12) * 60_000), evaluation } },
      },
    });
  const breakdown = (s1: number, s2: number, s3: number, comment: string) => ({
    feedback: "整体思路清楚，先了解了客户的收支；但在客户提出五年内买房后，没有回到期限去调整股票的比例。",
    rubricBreakdown: [
      { criterionId: c1.id, score: s1, maxScore: 30, comment: "收入、开支问得完整" },
      { criterionId: c2.id, score: s2, maxScore: 30, comment, evidence: [{ studentText: EVIDENCE, comment: "没有结合五年内买房的期限说明风险" }] },
      { criterionId: c3.id, score: s3, maxScore: 40, comment: "应急资金安排合理" },
    ],
  });
  const previous = await make(71, 240, true, breakdown(25, 18, 28, "风险讲得笼统"));
  const current = await make(78, 60, true, breakdown(26, 20, 32, "只给了结论，没说清为什么适合这个期限"));
  const hidden = await make(93, 30, false, { feedback: "不该提前看到的评语", rubricBreakdown: [{ criterionId: c2.id, score: 29, maxScore: 30, evidence: [{ studentText: "不该提前看到的原话" }] }] });
  return { instance, previous, current, hidden };
}

const drawerOf = (page: Page) => page.getByTestId("grade-feedback-drawer");

test("on a phone a grade opens a feedback drawer whose first screen holds the score, comment, the item to practise with its evidence and the other scores; closing restores filter, scroll and focus", async ({ pilot }) => {
  test.setTimeout(3 * 60_000);
  const { student } = pilot;
  const { current, hidden } = await seed(pilot);
  await student.setViewportSize({ width: 390, height: 844 });
  await student.goto("/grades");
  const row = student.locator(`[data-grade-row="${current.id}"]`);
  await expect(row).toBeVisible({ timeout: 30_000 });

  // Filter to simulations and scroll so the row sits lower on the page: both must come back after closing.
  await student.getByRole("button", { name: /^模拟\s*\d*$/ }).click();
  await row.scrollIntoViewIfNeeded();
  await student.evaluate(() => window.scrollBy(0, 40));
  const scrollBefore = await student.evaluate(() => window.scrollY);

  const tapped = Date.now();
  await row.click();
  const drawer = drawerOf(student);
  await expect(drawer).toBeVisible({ timeout: 1_500 });
  expect(Date.now() - tapped).toBeLessThan(1_500);
  await expect(student).toHaveURL(new RegExp(`[?&]focus=${current.id}`));

  // First screen: everything below is inside the drawer, above its buttons, without scrolling.
  await expect(drawer.getByTestId("drawer-score")).toContainText("78");
  await expect(drawer.getByTestId("drawer-score")).toContainText("得分率 78%");
  await expect(drawer.getByTestId("drawer-trend")).toHaveText("较上次模拟 +7");
  await expect(drawer).toContainText(/\d{4}-\d{2}-\d{2} \d{2}:\d{2} 批改/);
  await expect(drawer.getByTestId("drawer-feedback")).toContainText("AI 评语");
  await expect(drawer.getByTestId("drawer-feedback")).toContainText("整体思路清楚");
  const priority = drawer.getByTestId("drawer-priority");
  await expect(priority).toContainText("最值得先练这一项");
  await expect(priority).toContainText("风险与期限解释");
  await expect(priority).toContainText("20 / 30");
  await expect(priority.getByTestId("drawer-evidence")).toContainText(/评分依据 · 第 4 轮你的发言 \d{2}:\d{2}/);
  await expect(priority.getByTestId("drawer-evidence")).toContainText(EVIDENCE);
  const others = drawer.getByTestId("drawer-others");
  await expect(others).toContainText("其余评分维度");
  await expect(others).toContainText("另外 2 项");
  await expect(others).toContainText("需求了解");
  await expect(others).toContainText("26 / 30");
  await expect(others).toContainText("方案合理性");
  await expect(others).toContainText("32 / 40");
  const expand = drawer.getByRole("button", { name: "展开全部维度与 9 条对话" });
  const closeToList = drawer.getByRole("button", { name: "回到列表" });
  await expect(expand).toBeVisible();
  const footerTop = (await closeToList.boundingBox())!.y - 12;
  for (const id of ["drawer-score", "drawer-feedback", "drawer-priority", "drawer-others"]) {
    const box = (await drawer.getByTestId(id).boundingBox())!;
    expect(box.y, `${id} 在屏幕内`).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height, `${id} 不被底部按钮挡住`).toBeLessThanOrEqual(footerTop);
  }
  expect(await student.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  // Expand: every dimension and the whole dialogue; collapse again.
  await expand.click();
  await expect(drawer).toContainText("完整对话记录（9 条）");
  await expect(drawer.getByText("股票风险是不是太大了？我五年内可能买房。")).toBeVisible();
  await drawer.getByRole("button", { name: "收起" }).click();
  await expect(drawer.getByRole("button", { name: "展开全部维度与 9 条对话" })).toBeVisible();

  // Close: same filter, same scroll, focus back on the row, focus parameter gone.
  await closeToList.click();
  await expect(drawer).toHaveCount(0);
  await expect(student).not.toHaveURL(/focus=/);
  await expect(student.getByRole("button", { name: /^模拟\s*\d*$/ })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => student.evaluate(() => window.scrollY)).toBe(scrollBefore);
  await expect.poll(() => student.evaluate(() => document.activeElement?.getAttribute("data-grade-row"))).toBe(current.id);

  // The phone back key closes the drawer too.
  await row.click();
  await expect(drawerOf(student)).toBeVisible();
  await student.goBack();
  await expect(drawerOf(student)).toHaveCount(0);
  await expect(student).toHaveURL(/\/grades$/);

  // A grade that is not released: only its state. Its score, comment and evidence are not on the page or in the data.
  await student.locator(`[data-grade-row="${hidden.id}"]`).click();
  const hiddenDrawer = drawerOf(student);
  await expect(hiddenDrawer.getByTestId("drawer-unreleased")).toContainText("等老师公布后");
  await expect(hiddenDrawer.getByTestId("drawer-score")).toHaveCount(0);
  // (the score as it would show, not the bare digits: the random test prefix in the title can contain "93")
  await expect(hiddenDrawer).not.toContainText(/93\s*\/\s*100|得分率|AI 评语|评分依据 ·/);
  await expect(student.locator("body")).not.toContainText("不该提前看到");
  const apiText = await (await student.request.get(`/api/submissions/${hidden.id}`)).text();
  expect(apiText).not.toContain("不该提前看到");
  const data = JSON.parse(apiText).data;
  expect(data.score).toBeNull();
  expect(data.simulationSubmission.evaluation).toBeNull();
});

test("a link to one grade opens its drawer on a phone (also after a failed load and 重试), while a desktop keeps the list and the detail side by side", async ({ pilot }) => {
  test.setTimeout(3 * 60_000);
  const { student } = pilot;
  const { current } = await seed(pilot);

  // Direct link (from a notification) while the list fails to load once: a plain error with 重试, no drawer and no
  // guessed data; after 重试 the list loads and the linked grade's drawer opens. Closing leaves the plain list.
  await student.setViewportSize({ width: 390, height: 844 });
  let failures = 0;
  await student.route(/\/api\/submissions\?/, async (route) => {
    if (failures++ === 0) {
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ success: false, error: { code: "INTERNAL", message: "服务器开小差了" } }) });
    } else {
      await route.continue();
    }
  });
  await student.goto(`/grades?focus=${current.id}`);
  await expect(student.getByText("成绩没加载出来：服务器开小差了")).toBeVisible({ timeout: 30_000 });
  const drawer = drawerOf(student);
  await expect(drawer).toHaveCount(0);
  await student.getByRole("button", { name: "重试" }).click();
  await expect(drawer).toBeVisible({ timeout: 30_000 });
  await student.unroute(/\/api\/submissions\?/);
  await expect(drawer.getByTestId("drawer-score")).toContainText("78");
  await drawer.getByRole("button", { name: "关闭" }).click();
  await expect(drawer).toHaveCount(0);
  await expect(student).toHaveURL(/\/grades$/);
  await expect(student.locator(`[data-grade-row="${current.id}"]`)).toBeVisible();

  // A late hand-in: the drawer explains the deduction under the score, so the dimensions (before the deduction)
  // and the final score add up, as the desktop panel does.
  const late = await pilot.db.submission.create({
    data: {
      taskId: current.taskId,
      taskInstanceId: current.taskInstanceId,
      studentId: pilot.studentId,
      taskType: "simulation",
      status: "graded",
      score: 68,
      maxScore: 100,
      submittedAt: new Date(Date.now() - 20 * 60_000),
      gradedAt: new Date(Date.now() - 18 * 60_000),
      releasedAt: new Date(Date.now() - 15 * 60_000),
      simulationSubmission: {
        create: {
          transcript: dialogue(Date.now() - 40 * 60_000),
          evaluation: {
            feedback: "迟交的这份",
            rubricBreakdown: [],
            latePenalty: { applied: true, rate: 0.2, originalScore: 85, penaltyAmount: 17, adjustedScore: 68, label: "迟交 1 天，扣 20%" },
          },
        },
      },
    },
  });
  await student.goto(`/grades?focus=${late.id}`);
  const lateNote = drawerOf(student).getByTestId("late-penalty");
  await expect(lateNote).toBeVisible({ timeout: 30_000 });
  await expect(lateNote).toContainText("迟交 1 天，扣 20%");
  await expect(lateNote).toContainText(/原始得分 85\s*→\s*迟交扣分 −17（20%）\s*→\s*最终得分 68/);
  await expect(drawerOf(student).getByTestId("drawer-score")).toContainText("68");
  await drawerOf(student).getByRole("button", { name: "回到列表" }).click();
  await expect(drawerOf(student)).toHaveCount(0);

  // Desktop: no drawer; the selected grade shows in the right-hand column next to the list.
  await student.setViewportSize({ width: 1440, height: 900 });
  await student.goto("/grades");
  const row = student.locator(`[data-grade-row="${current.id}"]`);
  await row.click({ timeout: 30_000 });
  await expect(drawerOf(student)).toHaveCount(0);
  await expect(student).not.toHaveURL(/focus=/);
  const panel = student.getByText("整体思路清楚，先了解了客户的收支").first();
  await expect(panel).toBeVisible();
  const rowBox = (await row.boundingBox())!;
  const panelBox = (await panel.boundingBox())!;
  expect(panelBox.x).toBeGreaterThan(rowBox.x + rowBox.width - 1);
});

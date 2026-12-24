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
  const expand = drawer.getByRole("button", { name: "展开维度与 9 条对话" });
  const closeToList = drawer.getByRole("button", { name: "回到列表" });
  await expect(expand).toBeVisible();
  // 底栏：动作和对象（维度、9 条对话）在 390 和 375 宽都完整显示、不被截断；按钮高度不缩；读屏能读到完整说明
  await expect(expand).toHaveAccessibleDescription("展开后显示全部评分维度、完整评语和 9 条对话记录");
  const labelFits = () => expand.evaluate((b) => {
    const label = b.querySelector("span");
    return !!label && label.scrollWidth <= label.clientWidth;
  });
  for (const width of [390, 375]) {
    await student.setViewportSize({ width, height: width === 390 ? 844 : 812 });
    expect(await labelFits(), `${width} 宽底栏文字不截断`).toBe(true);
    expect((await expand.boundingBox())!.height, `${width} 宽展开按钮高度`).toBeGreaterThanOrEqual(40);
    expect((await closeToList.boundingBox())!.height, `${width} 宽回到列表高度`).toBeGreaterThanOrEqual(40);
  }
  await student.setViewportSize({ width: 390, height: 844 });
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
  await expect(drawer.getByRole("button", { name: "展开维度与 9 条对话" })).toBeVisible();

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
  await expect(hiddenDrawer.getByTestId("drawer-unreleased")).toContainText("成绩公布后就能看到");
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

test("a grade withdrawn after the list loaded is checked again on every open: no stale score or comment, the list summary refreshes, a late older answer is ignored, and an unverifiable state shows nothing", async ({ pilot }) => {
  test.setTimeout(3 * 60_000);
  const { student, teacher } = pilot;
  const { current } = await seed(pilot);
  const withdraw = async (released: boolean) => {
    const res = await teacher.request.post(`/api/submissions/${current.id}/release`, { data: { released } });
    expect(res.ok()).toBe(true);
  };
  await student.setViewportSize({ width: 390, height: 844 });
  await student.goto("/grades");
  const row = student.locator(`[data-grade-row="${current.id}"]`);
  await expect(row).toContainText("/ 100", { timeout: 30_000 });
  const drawer = drawerOf(student);
  const single = (url: URL) => url.pathname === `/api/submissions/${current.id}`;
  const STALE = /78\s*\/\s*100|得分率|AI 评语|评分依据 ·|整体思路清楚/;

  // The list was loaded while released; the teacher withdraws without the student reloading.
  await withdraw(false);
  let letThrough!: () => void;
  const held = new Promise<void>((resolve) => (letThrough = resolve));
  await student.route(single, async (route) => {
    await held;
    await route.continue();
  });
  await row.click();
  // While checking: only the frame, no cached score, comment or evidence.
  await expect(drawer.getByTestId("drawer-checking")).toContainText("正在核对这条成绩的最新状态");
  await expect(drawer.getByTestId("drawer-score")).toHaveCount(0);
  await expect(drawer).not.toContainText(STALE);
  letThrough();
  await expect(drawer.getByTestId("drawer-unreleased")).toContainText("成绩公布后就能看到");
  await expect(drawer).not.toContainText(STALE);
  await student.unroute(single);
  await drawer.getByRole("button", { name: "回到列表" }).click();
  await expect(drawer).toHaveCount(0);
  // The list summary follows: no score on the row any more.
  await expect(row).toContainText("已提交 · 等待公布");
  await expect(row).not.toContainText("/ 100");

  // Released again: the next open checks again and shows it.
  await withdraw(true);
  await row.click();
  await expect(drawer.getByTestId("drawer-score")).toContainText("78");
  await drawer.getByRole("button", { name: "回到列表" }).click();
  await expect(drawer).toHaveCount(0);

  // A late answer from an earlier open must not bring the old grade back: open (its check fetches "released" and is held),
  // close, the teacher withdraws, reopen (checked: withdrawn), then let the old answer arrive.
  let calls = 0;
  let fetched!: () => void;
  const firstFetched = new Promise<void>((resolve) => (fetched = resolve));
  let letStale!: () => void;
  const staleGate = new Promise<void>((resolve) => (letStale = resolve));
  await student.route(single, async (route) => {
    if (++calls > 1) return route.continue();
    const response = await route.fetch();
    fetched();
    await staleGate;
    await route.fulfill({ response }).catch(() => undefined);
  });
  await row.click();
  await firstFetched;
  await expect(drawer.getByTestId("drawer-checking")).toBeVisible();
  await drawer.getByRole("button", { name: "回到列表" }).click();
  await expect(drawer).toHaveCount(0);
  await withdraw(false);
  await row.click();
  await expect(drawer.getByTestId("drawer-unreleased")).toBeVisible();
  letStale();
  await student.waitForTimeout(1_000);
  await expect(drawer.getByTestId("drawer-unreleased")).toBeVisible();
  await expect(drawer).not.toContainText(STALE);
  await student.unroute(single);
  await drawer.getByRole("button", { name: "回到列表" }).click();
  await expect(row).toContainText("已提交 · 等待公布");

  // The check fails: still no details, only a way to retry; the retry shows the real state.
  await withdraw(true);
  let failOnce = true;
  await student.route(single, async (route) => {
    if (!failOnce) return route.continue();
    failOnce = false;
    await route.abort("connectionreset");
  });
  await row.click();
  await expect(drawer.getByTestId("drawer-check-failed")).toContainText("暂时核对不了这条成绩的最新状态");
  await expect(drawer).not.toContainText(STALE);
  await drawer.getByRole("button", { name: "重试" }).click();
  await expect(drawer.getByTestId("drawer-score")).toContainText("78");
  await student.unroute(single);
});

test("while a withdrawn grade is being checked, and after the check gets a 503 or finds the phone offline, the list row, the desktop detail and the summary show it as 待核实 with no old score, trend, comment or evidence; the latest check that succeeds shows the real state", async ({ pilot }) => {
  test.setTimeout(4 * 60_000);
  const { student, teacher } = pilot;
  const { current } = await seed(pilot);
  const release = async (released: boolean) => {
    const res = await teacher.request.post(`/api/submissions/${current.id}/release`, { data: { released } });
    expect(res.ok()).toBe(true);
  };
  const phone = () => student.setViewportSize({ width: 390, height: 844 });
  const desktop = () => student.setViewportSize({ width: 1440, height: 900 });
  const row = student.locator(`[data-grade-row="${current.id}"]`);
  const drawer = drawerOf(student);
  const detail = student.getByTestId("grade-detail");
  const summary = student.getByTestId("grades-summary");
  const single = (url: URL) => url.pathname === `/api/submissions/${current.id}`;
  const OLD = /78\s*\/\s*100|本次得分|得分率|AI 评语|评分依据 ·|整体思路清楚|只给了结论|\d 批改/;
  const releasedIn = async () => Number((await summary.textContent())?.match(/已公布 (\d+) 次/)?.[1]);
  const expectUnchecked = async (released: number) => {
    await expect(row.getByTestId("grade-row-unchecked")).toHaveText("待核实");
    await expect(row).not.toContainText("/ 100");
    await expect(row.getByTestId("grade-row-trend")).toHaveCount(0);
    await expect(summary).toContainText(`已公布 ${released} 次`);
    await expect(summary).toContainText("1 条待核实");
  };
  const expectWithdrawn = async (released: number) => {
    await expect(row).toContainText("已提交 · 等待公布");
    await expect(row.getByTestId("grade-row-unchecked")).toHaveCount(0);
    await expect(row).not.toContainText("/ 100");
    await expect(summary).toContainText(`已公布 ${released} 次`);
    await expect(summary).not.toContainText("待核实");
  };

  await phone();
  await student.goto("/grades");
  await expect(row).toContainText("/ 100", { timeout: 30_000 });
  await expect(row.getByTestId("grade-row-trend")).toHaveText("+7");
  const releasedAtLoad = await releasedIn();
  expect(releasedAtLoad).toBeGreaterThanOrEqual(2);
  await student.getByRole("button", { name: /^模拟\s*\d*$/ }).click();

  // 1) The teacher withdraws after the list loaded; the student's check is held and then answered with a 503.
  await release(false);
  let answer!: () => void;
  const gate = new Promise<void>((resolve) => (answer = resolve));
  await student.route(single, async (route) => {
    await gate;
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ success: false, error: { code: "SERVICE_UNAVAILABLE", message: "服务暂不可用" } }) });
  });
  await row.click();
  // While checking: the drawer shows only the frame, and under the overlay the row and the summary already say 待核实.
  await expect(drawer.getByTestId("drawer-checking")).toContainText("待核实");
  await expectUnchecked(releasedAtLoad - 1);
  answer();
  await expect(drawer.getByTestId("drawer-check-failed")).toContainText("暂时核对不了这条成绩的最新状态");
  await expect(drawer).not.toContainText(OLD);
  await expectUnchecked(releasedAtLoad - 1);
  // Closed: the list keeps 待核实, the filter stays on 模拟.
  await drawer.getByRole("button", { name: "回到列表" }).click();
  await expect(drawer).toHaveCount(0);
  await expectUnchecked(releasedAtLoad - 1);
  await expect(student.getByRole("button", { name: /^模拟\s*\d*$/ })).toHaveAttribute("aria-pressed", "true");
  // Desktop: the same grade is selected, its detail shows 待核实 with 重试, never the old comment, evidence or dialogue.
  await desktop();
  await expect(row).toHaveAttribute("aria-pressed", "true");
  await expect(detail.getByTestId("panel-check-failed")).toContainText("待核实");
  await expect(detail).not.toContainText(OLD);
  await expect(detail).not.toContainText(EVIDENCE);
  await expectUnchecked(releasedAtLoad - 1);
  // Recovery: 重试 on the desktop gets the real state (withdrawn) and every place follows it.
  await student.unroute(single);
  await detail.getByRole("button", { name: "重试" }).click();
  await expect(detail).toContainText("成绩公布后就能看到分数和评语");
  await expect(detail).not.toContainText(OLD);
  await expectWithdrawn(releasedAtLoad - 1);

  // 2) Fresh list while released, then the teacher withdraws and the phone goes offline before the student opens it.
  await release(true);
  await phone();
  await student.goto("/grades");
  await expect(row).toContainText("/ 100", { timeout: 30_000 });
  await expect(row.getByTestId("grade-row-trend")).toHaveText("+7");
  await release(false);
  await student.context().setOffline(true);
  await row.click();
  await expect(drawer.getByTestId("drawer-check-failed")).toContainText("暂时核对不了这条成绩的最新状态");
  await expect(drawer).not.toContainText(OLD);
  await expectUnchecked(releasedAtLoad - 1);
  await drawer.getByRole("button", { name: "回到列表" }).click();
  await expect(drawer).toHaveCount(0);
  await expectUnchecked(releasedAtLoad - 1);
  await desktop();
  await expect(detail.getByTestId("panel-check-failed")).toBeVisible();
  await expect(detail).not.toContainText(OLD);
  await expect(detail).not.toContainText(EVIDENCE);
  // Back on the phone, still offline: reopening checks again and fails again; nothing old leaks.
  await phone();
  await row.click();
  await expect(drawer.getByTestId("drawer-check-failed")).toBeVisible();
  await expectUnchecked(releasedAtLoad - 1);
  // Online again: 重试 in the drawer gets the real state (withdrawn); after closing the list and the summary follow it.
  await student.context().setOffline(false);
  await drawer.getByRole("button", { name: "重试" }).click();
  await expect(drawer.getByTestId("drawer-unreleased")).toContainText("成绩公布后就能看到");
  await expect(drawer).not.toContainText(OLD);
  await drawer.getByRole("button", { name: "回到列表" }).click();
  await expect(drawer).toHaveCount(0);
  await expectWithdrawn(releasedAtLoad - 1);

  // 3) Released again: the next successful check brings the score and the trend back everywhere.
  await release(true);
  await row.click();
  await expect(drawer.getByTestId("drawer-score")).toContainText("78");
  await expect(drawer.getByTestId("drawer-trend")).toHaveText("较上次模拟 +7");
  await drawer.getByRole("button", { name: "回到列表" }).click();
  await expect(row).toContainText("/ 100");
  await expect(row.getByTestId("grade-row-trend")).toHaveText("+7");
  await expect(summary).toContainText(`已公布 ${releasedAtLoad} 次`);
  await expect(summary).not.toContainText("待核实");
  await desktop();
  await expect(detail).toContainText("整体思路清楚");
});

test("switching between phone and desktop keeps the address and the selected grade in step, so the drawer never reopens the previous grade", async ({ pilot }) => {
  test.setTimeout(3 * 60_000);
  const { student } = pilot;
  const { previous, current } = await seed(pilot);
  await student.setViewportSize({ width: 390, height: 844 });
  await student.goto("/grades");
  await student.locator(`[data-grade-row="${current.id}"]`).click({ timeout: 30_000 });
  const drawer = drawerOf(student);
  await expect(drawer.getByTestId("drawer-score")).toContainText("78");
  await expect(student).toHaveURL(new RegExp(`[?&]focus=${current.id}`));

  // Desktop: no drawer; choose the other grade there.
  await student.setViewportSize({ width: 1440, height: 900 });
  await expect(drawer).toHaveCount(0);
  await student.locator(`[data-grade-row="${previous.id}"]`).click();
  await expect(student.locator(`[data-grade-row="${previous.id}"]`)).toHaveAttribute("aria-pressed", "true");
  await expect(student).toHaveURL(new RegExp(`[?&]focus=${previous.id}`));

  // Back on the phone: the drawer holds the grade chosen last, not the one opened before.
  await student.setViewportSize({ width: 390, height: 844 });
  await expect(drawer.getByTestId("drawer-score")).toContainText("71");
  await expect(drawer.getByTestId("drawer-score")).not.toContainText("78");
  await drawer.getByRole("button", { name: "回到列表" }).click();
  await expect(drawer).toHaveCount(0);
  await expect(student).toHaveURL(/\/grades$/);
});

test("a released grade with a score but no evaluation shows no trend, in the list and in the drawer alike", async ({ pilot }) => {
  test.setTimeout(3 * 60_000);
  const { student, db } = pilot;
  const { current } = await seed(pilot);
  const bare = await db.submission.create({
    data: {
      taskId: current.taskId,
      taskInstanceId: current.taskInstanceId,
      studentId: pilot.studentId,
      taskType: "simulation",
      status: "graded",
      score: 85,
      maxScore: 100,
      submittedAt: new Date(Date.now() - 20 * 60_000),
      gradedAt: new Date(Date.now() - 18 * 60_000),
      releasedAt: new Date(Date.now() - 15 * 60_000),
      simulationSubmission: { create: { transcript: dialogue(Date.now() - 40 * 60_000) } },
    },
  });
  await student.setViewportSize({ width: 390, height: 844 });
  await student.goto("/grades");
  const bareRow = student.locator(`[data-grade-row="${bare.id}"]`);
  await expect(bareRow).toContainText("/ 100", { timeout: 30_000 });
  // The list's rule: no evaluation, no trend (the row with an evaluation keeps its +7).
  await expect(bareRow.getByTestId("grade-row-trend")).toHaveCount(0);
  await expect(student.locator(`[data-grade-row="${current.id}"]`).getByTestId("grade-row-trend")).toHaveText("+7");
  await bareRow.click();
  const drawer = drawerOf(student);
  await expect(drawer.getByTestId("drawer-score")).toContainText("85");
  await expect(drawer.getByTestId("drawer-trend")).toHaveCount(0);
  await drawer.getByRole("button", { name: "回到列表" }).click();
  await student.locator(`[data-grade-row="${current.id}"]`).click();
  await expect(drawer.getByTestId("drawer-trend")).toHaveText("较上次模拟 +7");
});

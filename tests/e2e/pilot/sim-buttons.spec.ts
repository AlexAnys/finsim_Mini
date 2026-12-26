import type { Locator } from "@playwright/test";
import { PHONE } from "../infra/ui-checks";
import { test, expect, createPublished, login } from "./fixtures";

// 模拟对话页的按钮（产品负责人 2026-12-26）：电脑上「学习伙伴」「反馈」收在顶栏，不浮着压住配置栏；手机底栏看得出自己在哪一格。
const simulation = {
  taskName: "为一家三口做应急储备、子女教育金和养老三个目标的资产配置",
  taskType: "simulation",
  simulationConfig: { scenario: "为客户配置应急储备与分散投资", openingLine: "我有一笔存款，希望先了解风险。" },
  scoringCriteria: [{ name: "风险解释", maxPoints: 100, order: 0 }],
  allocationSections: [{ label: "资产配置", order: 0, items: [{ label: "定期存款", order: 0 }, { label: "股票基金", order: 1 }] }],
};
const PRIMARY = "rgb(30, 42, 94)"; // --fs-primary
const floating = 'button.fixed[aria-label="反馈"]:visible, button.fixed[aria-label="学习伙伴"]:visible';

/** 四角和正中都点得到它自己，也没伸出屏幕：没有别的东西压在上面 */
async function expectUncovered(name: string, target: Locator) {
  await expect(target, name).toBeVisible();
  const covered = await target.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const points = [[r.left + 4, r.top + 4], [r.right - 4, r.top + 4], [r.left + 4, r.bottom - 4], [r.right - 4, r.bottom - 4], [r.left + r.width / 2, r.top + r.height / 2]];
    return points.filter(([x, y]) => !el.contains(document.elementFromPoint(x, y))).length;
  });
  expect(covered, `${name} 有几个点被挡住`).toBe(0);
}

for (const [width, height] of [[1440, 900], [1280, 720], [1024, 768]] as const) {
  test(`电脑 ${width}×${height}：「提交给客户」和「合计」没被挡住，学习伙伴和反馈在顶栏里打得开`, async ({ pilot }) => {
    const { student } = pilot;
    const instance = await createPublished(pilot, simulation);
    await student.setViewportSize({ width, height });
    await student.goto(`/sim/${instance.id}`);
    await expectUncovered("合计", student.getByText(/^合计 \d+%$/));
    await expectUncovered("提交给客户", student.getByRole("button", { name: /^提交给客户/ }));
    await expect(student.locator(floating)).toHaveCount(0);

    const bar = student.getByRole("banner");
    for (const name of ["学习伙伴", "反馈", "更多操作", "交卷"]) await expectUncovered(name, bar.getByRole("button", { name, exact: true }));
    await bar.getByRole("button", { name: "学习伙伴", exact: true }).click();
    await expect(student.getByText("AI 学习助手，随时为你解答")).toBeVisible();
    await bar.getByRole("button", { name: "学习伙伴", exact: true }).click();
    await expect(student.getByText("AI 学习助手，随时为你解答")).toHaveCount(0);
    await bar.getByRole("button", { name: "反馈", exact: true }).click();
    await expect(student.getByRole("dialog")).toContainText("反馈一下");
  });
}

test("电脑上交卷预览页的反馈也在顶栏；没有顶栏的页面照旧有悬浮的反馈", async ({ pilot }) => {
  const { student } = pilot;
  const instance = await createPublished(pilot, simulation);
  await student.goto(`/sim/${instance.id}`);
  await student.getByPlaceholder(/^继续对话/).fill("我建议先留出六个月应急资金。");
  await student.getByRole("button", { name: /^发送/ }).click();
  await expect(student.getByText(/我希望先保留应急资金/).first()).toBeVisible();
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  await expect(student.getByTestId("review-main")).toBeVisible();
  await expect(student.locator(floating)).toHaveCount(0);
  await student.getByRole("banner").getByRole("button", { name: "反馈", exact: true }).click();
  await expect(student.getByRole("dialog")).toContainText("反馈一下");

  await student.goto("/sim/00000000-0000-4000-8000-000000000000");
  await expect(student.getByRole("link", { name: "退出模拟，返回作业列表" })).toBeVisible();
  await expect(student.locator(floating)).toHaveCount(1);
});

test("手机底栏选中的那一格用主色标出来，换格跟着变", async ({ pilot, browser }) => {
  const instance = await createPublished(pilot, simulation);
  const phone = await login(browser, "student1@finsim.edu.cn", PHONE);
  try {
    await phone.goto(`/sim/${instance.id}`);
    const tab = (name: string) => phone.getByRole("button", { name, exact: true });
    for (const [on, off] of [["对话", "背景"], ["配置", "对话"], ["背景", "配置"]]) {
      await tab(on).click();
      await expect(tab(on)).toHaveCSS("color", PRIMARY);
      await expect(tab(on)).toHaveCSS("border-top", `2px solid ${PRIMARY}`);
      await expect(tab(off)).not.toHaveCSS("color", PRIMARY);
    }
    await tab("提问").click();
    await expect(tab("提问")).toHaveCSS("color", PRIMARY);
  } finally {
    await phone.context().close();
  }
});

test("老师任务页的类型颜色和别处一致：模拟对话紫、测验蓝、主观题绿", async ({ pilot }) => {
  const { teacher } = pilot;
  await createPublished(pilot, simulation);
  await createPublished(pilot, { taskName: `${pilot.prefix}-主观`, taskType: "subjective", subjectiveConfig: { prompt: "说明应急储备的作用" }, scoringCriteria: [{ name: "完整", maxPoints: 100, order: 0 }] });
  await teacher.goto("/teacher/tasks");
  const badge = (name: string) => teacher.getByRole("table").getByText(name, { exact: true }).first();
  await expect(badge("模拟对话")).toHaveCSS("color", "rgb(91, 79, 184)");
  await expect(badge("主观题")).toHaveCSS("color", "rgb(15, 122, 90)");
});

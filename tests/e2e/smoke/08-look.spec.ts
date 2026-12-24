import { expect, test } from "@playwright/test";
import { loginAs } from "./_setup";

/** 只作查看、不合并：老师的「AI 设置」页长什么样，补充提示词存不存得住。 */
test("只作查看：AI 设置页", async ({ browser }) => {
  const page = await loginAs(browser, "teacher1");
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/teacher/ai-settings");
    await expect(page.getByText("平台 AI 能力配置")).toBeVisible();
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(`宽 ${width}：横向多出 ${wide} 像素`);
  }
  const body = await page.locator("main").last().innerText();
  console.log(["页面上的字：", ...body.split("\n").filter(Boolean).map((line) => line.slice(0, 60))].slice(0, 90).join("\n看|"));
  for (const word of ["服务商", "模型", "测试连接"]) console.log(`「${word}」出现 ${body.split(word).length - 1} 次`);
  const box = page.getByPlaceholder("例如：输出面向中职学生").first();
  const before = await box.inputValue();
  const save = async (text: string) => {
    await box.fill(text);
    await Promise.all([
      page.waitForResponse((r) => r.url().includes("/api/ai/tool-settings") && r.request().method() !== "GET").then((r) => console.log(`保存：HTTP ${r.status()}`)),
      page.getByRole("button", { name: "保存" }).first().click(),
    ]);
    await page.reload();
    await expect(box).toHaveValue(text);
  };
  await save("语言朴素一点");
  await save(before);
  console.log("补充提示词：存了、刷新后还在，已改回原样");
  await page.context().close();
});

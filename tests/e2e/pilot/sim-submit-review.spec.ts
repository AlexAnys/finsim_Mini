import { test, expect, createPublished, gradeRow } from "./fixtures";

// SIM-C 交卷预览：点「交卷」先到预览页（不提交、不计次），返回修改不丢内容；
// 只有「确认交卷」发起一次正式提交，连点也只算一次；提交失败留在预览页、草稿不丢。重来收进「更多」并单独确认。
const simulation = {
  taskType: "simulation",
  simulationConfig: { scenario: "为客户配置应急储备与分散投资", openingLine: "我有一笔存款，希望先了解风险。" },
  scoringCriteria: [{ name: "风险解释", maxPoints: 100, order: 0 }],
};

test("hand-in goes through a separate review page; going back keeps the draft, a failed hand-in keeps it too, and a double click submits once", async ({ pilot }) => {
  const { student, db } = pilot;
  const instance = await createPublished(pilot, simulation);
  const mine = { taskInstanceId: instance.id, studentId: pilot.studentId };
  await student.goto(`/sim/${instance.id}`);
  const composer = student.getByPlaceholder("继续对话…（Enter 发送，Shift + Enter 换行）");
  await composer.fill("我建议先留出六个月应急资金。");
  await student.getByRole("button", { name: /^发送/ }).click();
  await expect(student.getByText(/我希望先保留应急资金/).first()).toBeVisible();
  await composer.fill("这句还没发出去");

  // 重来在「更多」里，单独确认；取消后对话原样
  await student.getByRole("button", { name: "更多操作" }).click();
  await student.getByRole("menuitem", { name: /重来/ }).click();
  await expect(student.getByRole("alertdialog")).toContainText("重新开始这次对话？");
  await student.getByRole("button", { name: "取消", exact: true }).click();
  await expect(student.getByText("我建议先留出六个月应急资金。", { exact: true })).toBeVisible();

  // 交卷 → 预览页：实际轮次、消息数、最近回答、客户最后一问、提交次数；这一步没有提交
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  await expect(student).toHaveURL(/[?&]step=review/);
  await expect(student.getByTestId("review-turns")).toContainText("1");
  await expect(student.getByTestId("review-messages")).toContainText("3");
  await expect(student.getByTestId("review-recent-answers")).toContainText("我建议先留出六个月应急资金。");
  await expect(student.getByTestId("review-last-client")).toContainText("我希望先保留应急资金");
  await expect(student.getByText(/最后这句你还没回复/)).toBeVisible();
  await expect(student.getByTestId("review-attempts")).toContainText("还没交过，不限次数");
  await student.getByRole("button", { name: /查看完整对话/ }).click();
  await expect(student.getByRole("list", { name: "完整对话" })).toContainText("我有一笔存款，希望先了解风险。");
  expect(await db.submission.count({ where: mine })).toBe(0);

  // 返回修改：回到对话页，输入框里没发的字还在，没有提交
  await student.getByRole("button", { name: "返回修改" }).last().click();
  await expect(student).not.toHaveURL(/step=review/);
  await expect(composer).toHaveValue("这句还没发出去");
  expect(await db.submission.count({ where: mine })).toBe(0);

  // 去回复：回到对话页并把光标放进输入框
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  await student.getByRole("button", { name: "去回复" }).click();
  await expect(composer).toBeFocused();

  // 提交失败：留在预览页说明原因，草稿和对话都在，没有提交
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  let posts = 0;
  await student.route("**/api/submissions", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts++;
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ success: false, error: { code: "UNAVAILABLE", message: "服务暂时不可用" } }) });
  });
  await student.getByRole("button", { name: "确认交卷", exact: true }).click();
  await expect(student.getByRole("alert").filter({ hasText: "交卷没有成功" })).toContainText("交卷没有成功：服务暂时不可用");
  await expect(student.getByTestId("review-recent-answers")).toContainText("我建议先留出六个月应急资金。");
  expect(posts).toBe(1);
  expect(await db.submission.count({ where: mine })).toBe(0);
  const draftKeys = await student.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("finsim_sim_draft_")));
  expect(draftKeys.length).toBeGreaterThan(0);
  await student.unroute("**/api/submissions");

  // 连点确认：只发一次正式提交，只有一份答卷
  let confirmPosts = 0;
  student.on("request", (req) => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/submissions") confirmPosts++;
  });
  await student.getByRole("button", { name: "确认交卷", exact: true }).dblclick();
  // 交卷成功：离开预览页，地址去掉预览标记（刷新或后退不会回到一份已经交掉的预览）
  await expect(student.getByRole("button", { name: "确认交卷", exact: true })).toHaveCount(0);
  await expect(student).not.toHaveURL(/step=review/);
  const row = await gradeRow(pilot, instance.id);
  expect(Number(row.score)).toBe(80);
  expect(confirmPosts).toBe(1);
  expect(await db.submission.count({ where: mine })).toBe(1);
  const saved = await db.simulationSubmission.findUniqueOrThrow({ where: { submissionId: row.id } });
  expect(JSON.stringify(saved.transcript)).toContain("六个月应急资金");
  expect(JSON.stringify(saved.transcript)).not.toContain("这句还没发出去");
});

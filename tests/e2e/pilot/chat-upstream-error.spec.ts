import { test, expect, createPublished, gradeRow, mockControl, submitSimulation } from "./fixtures";

// 模拟对话时 AI 服务报错：能换备用模型就照常回答；换不了就提示重试、把学生的话放回输入框，
// 不拿「客户暂时没有回应」充当客户说的话存进对话记录。
const simulation = {
  taskType: "simulation",
  simulationConfig: { scenario: "为客户配置应急储备与分散投资", openingLine: "我有一笔存款，希望先了解风险。" },
  scoringCriteria: [{ name: "风险解释", maxPoints: 100, order: 0 }],
};
const FIRST = "我建议先留出六个月应急资金。";
const SECOND = "剩下的分散配置，并解释期限和风险。";

test("an upstream error in the conversation uses the backup model, and a full outage asks the student to resend instead of faking a customer reply", async ({ pilot }) => {
  const { student, db } = pilot;
  const instance = await createPublished(pilot, simulation);
  await student.goto(`/sim/${instance.id}`);
  const composer = student.getByPlaceholder("继续对话…（Enter 发送，Shift + Enter 换行）");
  const send = student.getByRole("button", { name: /^发送/ });
  const reply = student.getByText(/我希望先保留应急资金/);

  // 主模型报一次 503：学生照常看到客户回复
  await mockControl({ reset: true, failNext: 1, statusCode: 503 });
  await composer.fill(FIRST);
  await send.click();
  await expect(reply).toHaveCount(1);
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue("");

  // 主备都不可用：提示重试，刚才的话回到输入框
  await mockControl({ reset: true, mode: "error", statusCode: 503 });
  await composer.fill(SECOND);
  await send.click();
  await expect(student.getByText("AI 服务暂时不可用，请稍后重试")).toBeVisible();
  await expect(composer).toBeEnabled();
  await expect(composer).toHaveValue(SECOND);
  await expect(student.getByText(/客户暂时没有回应/)).toHaveCount(0);
  await expect(student.getByText(/联系老师/)).toHaveCount(0);

  // 没得到回复的话还在对话里，刷新也不丢
  await expect(student.getByText(SECOND, { exact: true }).first()).toBeVisible();

  // 恢复后点一下发送就接着聊，交上去的对话里每句话只有一次
  await mockControl({ reset: true });
  await send.click();
  await expect(reply).toHaveCount(2);
  await expect(composer).toBeEnabled();
  await submitSimulation(student, db, instance.id);
  const row = await gradeRow(pilot, instance.id);
  expect(row.reviewReason).toBeNull();
  const saved = await db.simulationSubmission.findUniqueOrThrow({ where: { submissionId: row.id } });
  const transcript = saved.transcript as Array<{ role: string; text: string }>;
  expect(transcript.map((m) => m.role)).toEqual(["ai", "student", "ai", "student", "ai"]);
  expect(transcript.filter((m) => m.role === "student").map((m) => m.text)).toEqual([FIRST, SECOND]);
});

test("starting over after an unanswered message clears the put-back text and its note", async ({ pilot }) => {
  const { student } = pilot;
  const instance = await createPublished(pilot, simulation);
  await student.goto(`/sim/${instance.id}`);
  const composer = student.getByPlaceholder("继续对话…（Enter 发送，Shift + Enter 换行）");
  await mockControl({ reset: true, mode: "error", statusCode: 503 });
  await composer.fill(FIRST);
  await student.getByRole("button", { name: /^发送/ }).click();
  await expect(student.getByText("AI 服务暂时不可用，请稍后重试")).toBeVisible();
  await student.reload();
  const note = student.getByText("上一句还没得到客户的回复，已放回下面，点发送就是重发。");
  await expect(note).toBeVisible();
  await expect(composer).toHaveValue(FIRST);

  await student.getByRole("button", { name: "更多操作" }).click();
  await student.getByRole("menuitem", { name: /重来/ }).click();
  await student.getByRole("alertdialog").getByRole("button", { name: "确认重来", exact: true }).click();
  await expect(note).toHaveCount(0);
  await expect(composer).toHaveValue("");
  await expect(student.getByText(FIRST, { exact: true })).toHaveCount(0);
});

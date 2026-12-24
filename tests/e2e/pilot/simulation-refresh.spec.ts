import { test, expect, createPublished, gradeRow, submitSimulation } from "./fixtures";

// 客户还没说完就刷新：以前半句回复留在对话里，交卷后核对不上，学生一直没有分。
const simulation = {
  taskType: "simulation",
  simulationConfig: { scenario: "为客户配置应急储备与分散投资", openingLine: "我有一笔存款，希望先了解风险。" },
  scoringCriteria: [{ name: "风险解释", maxPoints: 100, order: 0 }],
};
const FIRST = "我建议先留出六个月应急资金。";
const SECOND = "剩下的分散配置，并解释期限和风险。";

test("refreshing before the customer answers keeps the sentence, says so, and the hand-in is graded normally", async ({ pilot }) => {
  const { student, db } = pilot;
  const instance = await createPublished(pilot, simulation);
  const composer = student.getByPlaceholder("继续对话…（Enter 发送，Shift + Enter 换行）");
  const send = student.getByRole("button", { name: /^发送/ });
  const reply = student.getByText(/我希望先保留应急资金/);

  // 请求一直没回来时刷新
  await student.goto(`/sim/${instance.id}`);
  await student.route("**/api/ai/chat", () => {});
  await composer.fill(FIRST);
  await send.click();
  await expect(student.getByText(FIRST, { exact: true }).first()).toBeVisible();
  await student.unroute("**/api/ai/chat");
  await student.reload();
  await expect(composer).toHaveValue(FIRST);
  await expect(student.getByText(/上一句还没得到客户的回复/)).toBeVisible();
  await send.click();
  await expect(reply).toHaveCount(1);
  await expect(student.getByText(/上一句还没得到客户的回复/)).toHaveCount(0);

  // 旧版本存下的草稿里有半句回复：打开时去掉，学生接着聊就行
  await student.evaluate(([id, half]) => {
    const key = Object.keys(localStorage).find((k) => k.startsWith("finsim_sim_draft_") && k.endsWith(id))!;
    const draft = JSON.parse(localStorage.getItem(key)!);
    const timestamp = new Date().toISOString();
    draft.messages.push({ id: "said", role: "student", text: half, timestamp }, { id: "half", role: "ai", text: "其实我最", mood: "NEUTRAL", timestamp });
    const saved = JSON.stringify(draft);
    addEventListener("pagehide", () => localStorage.setItem(key, saved));
  }, [instance.id, SECOND]);
  await student.reload();
  await expect(student.getByText("其实我最", { exact: true })).toHaveCount(0);
  await expect(composer).toHaveValue(SECOND);
  await send.click();
  await expect(reply).toHaveCount(2);

  await submitSimulation(student, db, instance.id);
  const row = await gradeRow(pilot, instance.id);
  expect(row.reviewReason).toBeNull();
  expect(row.score).not.toBeNull();
  const saved = await db.simulationSubmission.findUniqueOrThrow({ where: { submissionId: row.id } });
  const transcript = saved.transcript as Array<{ role: string; text: string }>;
  expect(transcript.map((m) => m.role)).toEqual(["ai", "student", "ai", "student", "ai"]);
  expect(transcript.filter((m) => m.role === "student").map((m) => m.text)).toEqual([FIRST, SECOND]);
});

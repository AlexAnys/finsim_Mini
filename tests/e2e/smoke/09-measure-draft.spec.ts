import { expect, test } from "@playwright/test";
import { apiLoginAs } from "./_setup";

/** 只作测量，不合并：用真的 AI 出一次题 */
test("只作测量：老师用 AI 出题", async ({ baseURL }) => {
  test.setTimeout(180_000);
  const teacher = await apiLoginAs(baseURL!, "teacher1");
  const res = await teacher.post("/api/ai/task-draft/quiz", { data: { courseName: "个人理财", chapterName: "复利", prompt: "出 3 道单选题" }, timeout: 150_000 });
  expect(res.status()).toBe(200);
  const { questions } = (await res.json()).data;
  console.log(`AI 出题：${questions.length} 道`);
  expect(questions.length).toBeGreaterThan(0);
  await teacher.dispose();
});

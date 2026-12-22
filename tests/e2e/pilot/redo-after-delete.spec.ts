import type { Page } from "@playwright/test";
import { test, expect, api, createPublished, objectiveQuestion, type Pilot } from "./fixtures";

// 老师删掉提交让学生重做：交卷时回执丢过的浏览器还记着旧编号，也要能重新交上，不能一直提示「已被老师删除」。

/** 按下交卷：服务器收下并落库，但回执在路上丢了 */
async function handInButLoseReceipt(page: Page, press: () => Promise<void>) {
  await page.route("**/api/submissions", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await route.fetch();
    await route.abort("connectionreset");
  });
  const lost = page.waitForEvent("requestfailed", (request) => request.method() === "POST" && request.url().endsWith("/api/submissions"));
  await press();
  await lost;
  await page.unroute("**/api/submissions");
}

/** 老师删掉这个学生在这个任务里唯一的一份 */
async function teacherDeletes({ db, teacher, studentId }: Pilot, taskInstanceId: string) {
  const row = await db.submission.findFirstOrThrow({ where: { taskInstanceId, studentId, deletedAt: null } });
  await api(teacher.request, "delete", `/api/submissions/${row.id}`);
}

const live = ({ db, studentId }: Pilot, taskInstanceId: string) => db.submission.count({ where: { taskInstanceId, studentId, deletedAt: null } });

test("a deleted adaptive quiz starts over and the second hand-in goes through in the same browser", async ({ pilot }) => {
  const { student } = pilot;
  const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "adaptive", maxQuestions: 2, startDifficulty: 1, difficultyStep: 1 }, quizQuestions: Array.from({ length: 3 }, (_, i) => objectiveQuestion(`重做第${i + 1}题：分散投资的作用？`, i)) });
  const answerAll = async () => {
    for (const n of [1, 2]) {
      await expect(student.getByText(new RegExp(`第 ${n} 题`))).toBeVisible({ timeout: 30_000 });
      await student.getByRole("radio", { name: /分散风险/ }).check();
      await student.getByRole("button", { name: "提交本题", exact: true }).click();
    }
    await expect(student.getByRole("button", { name: "提交答卷", exact: true })).toBeVisible();
  };
  await student.goto(`/tasks/${instance.id}`);
  await answerAll();
  await handInButLoseReceipt(student, () => student.getByRole("button", { name: "提交答卷", exact: true }).click());
  await teacherDeletes(pilot, instance.id);

  await student.reload();
  await answerAll();
  await student.getByRole("button", { name: "提交答卷", exact: true }).click();
  await expect.poll(() => live(pilot, instance.id)).toBe(1);
});

test("a deleted quiz can be handed in again after one refresh", async ({ pilot }) => {
  const { student } = pilot;
  const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "fixed" }, quizQuestions: [objectiveQuestion("分散投资的作用？")] });
  const handIn = async () => {
    await student.getByRole("radio", { name: /分散风险/ }).check();
    await student.getByRole("button", { name: "提交答卷" }).first().click();
  };
  await student.goto(`/tasks/${instance.id}`);
  await handInButLoseReceipt(student, handIn);
  await teacherDeletes(pilot, instance.id);

  await student.reload();
  await handIn();
  await expect(student.getByText("上次交的那份已被老师删除，请刷新页面后重新提交")).toBeVisible();
  expect(await live(pilot, instance.id)).toBe(0);
  await student.reload();
  await handIn();
  await expect.poll(() => live(pilot, instance.id)).toBe(1);
});

test("a deleted timed quiz gives the full time back instead of handing the old answers in again by itself", async ({ pilot }) => {
  const { student } = pilot;
  const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "fixed", timeLimitMinutes: 10 }, quizQuestions: [objectiveQuestion("分散投资的作用？")] });
  const submit = student.getByRole("button", { name: "提交答卷" }).first();
  await student.goto(`/tasks/${instance.id}`);
  await student.getByRole("radio", { name: /分散风险/ }).check();
  await handInButLoseReceipt(student, () => submit.click());
  await teacherDeletes(pilot, instance.id);
  // 学生离开时只剩 1 秒：刷新后马上到点，会自动交一次
  await student.evaluate((id) => {
    const key = Object.keys(localStorage).find((k) => k.startsWith("finsim_quiz_draft_") && k.endsWith(id))!;
    const saved = JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), timeRemaining: 1 });
    addEventListener("pagehide", () => localStorage.setItem(key, saved));
  }, instance.id);

  await student.reload();
  await expect(student.getByText("上次交的那份已被老师删除，请刷新页面后重新提交")).toBeVisible();
  await student.reload();
  await expect(student.getByText(/(09:5|10:0)\d/).first()).toBeVisible();
  expect(await live(pilot, instance.id)).toBe(0);
  await submit.click();
  await expect.poll(() => live(pilot, instance.id)).toBe(1);
});

test("a deleted essay can be handed in again after one refresh", async ({ pilot }) => {
  const { student } = pilot;
  const instance = await createPublished(pilot, { taskType: "subjective", subjectiveConfig: { prompt: "说明应急储备的作用" }, scoringCriteria: [{ name: "内容", maxPoints: 100, order: 0 }] });
  const press = () => student.getByRole("button", { name: "提交", exact: true }).first().click();
  await student.goto(`/tasks/${instance.id}`);
  await student.getByPlaceholder("请在此输入你的答案...").fill("先留出六个月的生活费，再考虑投资。");
  await handInButLoseReceipt(student, press);
  await teacherDeletes(pilot, instance.id);

  await student.reload();
  for (let i = 0; i < 2 && (await live(pilot, instance.id)) === 0; i++) {
    if (i) await student.reload();
    const box = student.getByPlaceholder("请在此输入你的答案...");
    if (!(await box.inputValue())) await box.fill("先留出六个月的生活费，再考虑投资。");
    const answered = student.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/submissions"));
    await press();
    await answered;
  }
  await expect.poll(() => live(pilot, instance.id)).toBe(1);
});

test("a deleted simulation can be handed in again after one refresh", async ({ pilot }) => {
  const { student } = pilot;
  const instance = await createPublished(pilot, { taskType: "simulation", simulationConfig: { scenario: "为客户配置应急储备", openingLine: "我有一笔存款，希望先了解风险。" }, scoringCriteria: [{ name: "风险解释", maxPoints: 100, order: 0 }] });
  const composer = student.getByPlaceholder("继续对话…（Enter 发送，Shift + Enter 换行）");
  await student.goto(`/sim/${instance.id}`);
  await composer.fill("我建议先留出六个月应急资金。");
  await student.getByRole("button", { name: /^发送/ }).click();
  await expect(composer).toBeEnabled({ timeout: 30_000 });
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  await handInButLoseReceipt(student, () => student.getByRole("button", { name: "确认交卷", exact: true }).click());
  await teacherDeletes(pilot, instance.id);

  // 对话还在草稿里：刷新后最多被告知一次，再确认就交上
  for (let i = 0; i < 2 && (await live(pilot, instance.id)) === 0; i++) {
    await student.reload();
    const confirm = student.getByRole("button", { name: "确认交卷", exact: true });
    await expect(confirm).toBeEnabled({ timeout: 30_000 });
    const answered = student.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/submissions"));
    await confirm.click();
    await answered;
  }
  await expect.poll(() => live(pilot, instance.id)).toBe(1);
});

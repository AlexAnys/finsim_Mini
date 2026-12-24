import { test, expect, api, createPublished, objectiveQuestion } from "./fixtures";

// 交过的限时测验再从课表、通知进来，以前打开的是空白新卷：倒数到点会自动交白卷，盖掉原来的成绩。
test("a handed-in timed quiz stops at a notice until the student asks to redo it", async ({ pilot }) => {
  const { db, student, studentId } = pilot;
  const instance = await createPublished(pilot, {
    taskType: "quiz", quizConfig: { mode: "fixed", timeLimitMinutes: 10 }, quizQuestions: [objectiveQuestion("分散投资的作用？")],
  });
  const live = () => db.submission.count({ where: { taskInstanceId: instance.id, studentId, deletedAt: null } });
  const handIn = async () => {
    await student.getByRole("radio", { name: /分散风险/ }).check();
    await student.getByRole("button", { name: "提交答卷" }).first().click();
  };
  const redo = async () => {
    await student.getByRole("button", { name: "再做一次", exact: true }).click();
    await student.getByRole("alertdialog").getByRole("link", { name: "再做一次", exact: true }).click();
  };
  const notice = student.getByText(/你已经交过/);

  await student.goto(`/tasks/${instance.id}`);
  await handIn();
  await expect.poll(live).toBe(1);
  await expect(student.getByRole("radio")).toHaveCount(0); // 等页面收到回执再走

  // 课表和通知里的链接都是这个地址
  await student.goto(`/tasks/${instance.id}`);
  await expect(notice).toBeVisible();
  await expect(student.getByRole("radio")).toHaveCount(0);

  await redo();
  await handIn();
  await expect.poll(live).toBe(2);
  await expect(student.getByRole("radio")).toHaveCount(0);

  // 地址里还带着上一次的「再做一次」，刷新也不会再开一份
  await student.reload();
  await expect(notice).toBeVisible();
  const mine = await api(student.request, "get", `/api/lms/task-instances/${instance.id}`);
  expect(mine.handIns.count).toBe(2);

  // 交上去了但回执丢了：再做一次是新的一份，不会拿着旧编号把新答案丢掉
  await redo();
  await student.route("**/api/submissions", async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await handIn();
  await expect.poll(live).toBe(3);
  await student.goto(`/tasks/${instance.id}`);
  await expect(notice).toBeVisible();
  await redo();
  await expect(student.getByRole("radio", { name: /分散风险/ })).not.toBeChecked();
  await handIn();
  await expect.poll(live).toBe(4);
});

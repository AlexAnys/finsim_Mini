import { randomUUID } from "node:crypto";
import { test, expect, api, createPublished, gradeRow, objectiveQuestion } from "./fixtures";

// 发布以后老师能改截止时间：延期后交的不扣分，已经批过的分不变，撤销重批才按新时间算。
test("the teacher moves the deadline on the class page: later work is not penalised, graded scores stay until regraded", async ({ pilot }) => {
  const { teacher, student, stranger, db } = pilot;
  const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "fixed" }, quizQuestions: [objectiveQuestion("分散投资的作用？")] });
  const question = await db.quizQuestion.findFirstOrThrow({ where: { taskId: instance.taskId } });
  const handIn = () => api(student.request, "post", "/api/submissions", { requestId: randomUUID(), taskType: "quiz", taskId: instance.taskId, taskInstanceId: instance.id, answers: [{ questionId: question.id, selectedOptionIds: ["A"] }] });
  const scores = async () => (await db.submission.findMany({ where: { taskInstanceId: instance.id }, orderBy: { submittedAt: "asc" } })).map((row) => Number(row.score));
  await db.taskInstance.update({ where: { id: instance.id }, data: { dueAt: new Date(Date.now() - 3_600_000), releaseMode: "auto", autoReleaseAt: new Date(Date.now() + 3_600_000) } });
  await handIn();
  const { id: lateId } = await gradeRow(pilot, instance.id);
  expect(await scores()).toEqual([1.6]);

  await teacher.goto(`/teacher/instances/${instance.id}`);
  await teacher.getByRole("button", { name: "改截止时间" }).click();
  const dialog = teacher.getByRole("dialog");
  const [time, save] = [dialog.getByLabel("新的截止时间"), dialog.getByRole("button", { name: "保存", exact: true })];
  // 原来的时间已经过了：要晚于现在才能存
  await expect(dialog.getByText("截止时间要晚于现在")).toBeVisible();
  await expect(save).toBeDisabled();
  await time.fill(await teacher.evaluate(() => { const d = new Date(Date.now() + 2 * 86400_000); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); }));
  await expect(dialog.getByText("有 1 份已经扣了迟交分，改时间不会退回来。要退，打开那一份，把分改回原始得分。")).toBeVisible();
  await expect(dialog.getByText(/自动公布，早于新的截止时间，要改请到公布设置/)).toBeVisible();
  await save.click();
  await expect(dialog).toHaveCount(0);
  const { dueAt } = await db.taskInstance.findUniqueOrThrow({ where: { id: instance.id } });
  expect(dueAt.getTime()).toBeGreaterThan(Date.now() + 86400_000);

  // 学生看到的不再是过期；再交一份不扣分，扣过的那份没变
  await student.goto(`/tasks/${instance.id}?redo=${lateId}`);
  await expect(student.getByText(/^截止: /)).toBeVisible();
  await expect(student.getByText(/迟交扣 20%/)).toHaveCount(0);
  await handIn();
  await expect.poll(scores, { timeout: 45_000 }).toEqual([1.6, 2]);
  // 撤销再重批，才按新的时间算
  await api(teacher.request, "post", `/api/submissions/${lateId}/ungrade`, {});
  await api(teacher.request, "post", `/api/submissions/${lateId}/retry-grade`, {});
  await expect.poll(scores, { timeout: 45_000 }).toEqual([2, 2]);

  const denied = await stranger.request.patch(`/api/lms/task-instances/${instance.id}`, { data: { dueAt: new Date(Date.now() + 9 * 86400_000).toISOString() } });
  expect(denied.status()).toBe(403);
});

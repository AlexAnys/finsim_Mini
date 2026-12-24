import { randomUUID } from "node:crypto";
import { test, expect, api, createPublished, gradeRow, objectiveQuestion } from "./fixtures";

// 发布以后老师能改截止时间：延期后交的不扣分，已经批过的分不变，撤销重批才按新时间算；往前改会催一次还没交的。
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

  const localInput = (days: number) => teacher.evaluate((ms) => { const d = new Date(Date.now() + ms); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); }, days * 86400_000);
  const reminders = () => db.notification.findMany({ where: { type: "remind", href: { contains: instance.id } }, select: { userId: true, body: true } });
  await teacher.goto(`/teacher/instances/${instance.id}`);
  await teacher.getByRole("button", { name: "改截止时间" }).click();
  const dialog = teacher.getByRole("dialog");
  const [time, save] = [dialog.getByLabel("新的截止时间"), dialog.getByRole("button", { name: "保存", exact: true })];
  // 原来的时间已经过了：要晚于现在才能存
  await expect(dialog.getByText("截止时间要晚于现在")).toBeVisible();
  await expect(save).toBeDisabled();
  await time.fill(await localInput(2));
  await expect(dialog.getByText("有 1 份已经扣了迟交分，改时间不会退回来。要退，逐份打开，按扣分前的原始得分保存。")).toBeVisible();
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

  // 往后延不打扰学生；往前改，自动催一次还没交的，写的是新时间，交过的不催
  expect(await reminders()).toEqual([]);
  await teacher.getByRole("button", { name: "改截止时间" }).click();
  await time.fill(await localInput(1));
  await expect(dialog.getByText("比原来早，保存后会提醒还没交的学生。")).toBeVisible();
  await save.click();
  await expect(teacher.getByText("已提醒 3 名还没交的学生")).toBeVisible();
  const moved = (await db.taskInstance.findUniqueOrThrow({ where: { id: instance.id } })).dueAt;
  const told = await reminders();
  expect(moved.getTime()).toBeLessThan(dueAt.getTime());
  expect(told.map((row) => row.userId)).not.toContain(pilot.studentId);
  expect(told.map((row) => row.body)).toEqual(Array(3).fill(`截止 ${moved.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}`));

  // 10 分钟内：时间没变的不重复催，又往前改了的再催一次
  const remind = () => api(teacher.request, "post", `/api/lms/task-instances/${instance.id}/remind`);
  expect((await remind()).reminded).toBe(0);
  await api(teacher.request, "patch", `/api/lms/task-instances/${instance.id}`, { dueAt: new Date(moved.getTime() - 3_600_000).toISOString() });
  expect((await remind()).reminded).toBe(3);

  const denied = await stranger.request.patch(`/api/lms/task-instances/${instance.id}`, { data: { dueAt: new Date(Date.now() + 9 * 86400_000).toISOString() } });
  expect(denied.status()).toBe(403);
});

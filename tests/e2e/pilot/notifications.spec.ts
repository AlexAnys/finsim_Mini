import { test, expect, api, createPublished } from "./fixtures";

// Audit 1-1 / 1-2: the bell is a real in-app inbox. Publishing a task, a teacher's reminder and a released grade each
// reach the student, who sees them in the bell and can open them. Reminders do not repeat within 10 minutes, only the
// teacher who runs the task can send them, and nobody can read or mark someone else's notifications.
test("students hear about new tasks, reminders and released grades in the bell", async ({ pilot }) => {
  test.setTimeout(3 * 60_000);
  const { db, teacher, student, stranger } = pilot;
  const instance = await createPublished(pilot, {
    taskType: "subjective", subjectiveConfig: { prompt: "写一份预算" }, scoringCriteria: [{ name: "完整性", maxPoints: 100, order: 0 }],
  });
  const taskHref = `/tasks/${instance.id}`;
  const count = (type: string, href: string) => db.notification.count({ where: { userId: pilot.studentId, type, href } });

  expect(await count("task_published", taskHref)).toBe(1);

  await teacher.goto(`/teacher/instances/${instance.id}`);
  await teacher.getByRole("button", { name: "催交" }).first().click();
  await expect(teacher.locator("[data-sonner-toast]").first()).toContainText(/已提醒 \d+ 名还没交的学生/, { timeout: 15_000 });
  expect(await count("remind", taskHref)).toBe(1);
  const again = await api(teacher.request, "post", `/api/lms/task-instances/${instance.id}/remind`);
  expect(again.reminded).toBe(0);
  expect(await count("remind", taskHref)).toBe(1);
  expect((await stranger.request.post(`/api/lms/task-instances/${instance.id}/remind`)).status()).toBe(403);

  const submission = await db.submission.create({ data: {
    studentId: pilot.studentId, taskId: instance.taskId, taskInstanceId: instance.id, taskType: "subjective",
    status: "graded", score: 80, maxScore: 100, submittedAt: new Date(), gradedAt: new Date(),
  } });
  await api(teacher.request, "post", `/api/submissions/${submission.id}/release`, { released: true });
  await api(teacher.request, "post", `/api/submissions/${submission.id}/release`, { released: true });
  const gradeHref = `/grades?focus=${submission.id}`;
  expect(await count("grade_released", gradeHref)).toBe(1); // publishing twice tells the student once

  // Someone else's notifications stay theirs
  const strangerView = await api(stranger.request, "get", "/api/notifications");
  expect(strangerView.items.some((n: { href: string }) => n.href === gradeHref)).toBe(false);
  const mine = await db.notification.findFirstOrThrow({ where: { userId: pilot.studentId, href: gradeHref } });
  expect((await api(stranger.request, "post", "/api/notifications/read", { ids: [mine.id] })).updated).toBe(0);

  await student.goto("/dashboard");
  const bell = student.getByRole("button", { name: /通知（\d+ 条未读）/ });
  await expect(bell).toBeVisible({ timeout: 30_000 });
  await bell.click();
  const item = student.getByRole("button", { name: new RegExp(`成绩已公布：${instance.title}`) });
  await expect(item).toBeVisible();
  await expect(student.getByRole("button", { name: new RegExp(`老师提醒你完成：${instance.title}`) })).toBeVisible();
  await item.click();
  await expect(student).toHaveURL(new RegExp(`/grades\\?focus=${submission.id}$`));
  await expect.poll(async () => (await db.notification.findUniqueOrThrow({ where: { id: mine.id } })).readAt).not.toBeNull();
});

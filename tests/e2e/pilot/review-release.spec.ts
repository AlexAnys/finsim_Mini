import { test, expect, api, createPublished, gradeRow, login } from "./fixtures";

// Audit D7: graded work the students cannot see yet counts as 需审核 on the teacher dashboard, and the teacher can
// release one task's grades from there after confirming how many. Only that task's grades are released.
test("需审核 includes graded-but-unreleased work and releases one task's grades after confirming the count", async ({ pilot }) => {
  test.setTimeout(3 * 60_000);
  const { db, teacher } = pilot;
  const instance = await createPublished(pilot, {
    taskType: "subjective", subjectiveConfig: { prompt: "写一份预算" }, scoringCriteria: [{ name: "完整性", maxPoints: 70, order: 0 }],
  });
  const students = await db.user.findMany({ where: { classId: pilot.classId, role: "student" }, orderBy: { email: "asc" }, select: { id: true } });
  const base = { taskId: instance.taskId, taskInstanceId: instance.id, taskType: "subjective" as const, submittedAt: new Date(), gradedAt: new Date() };
  await db.submission.create({ data: { ...base, studentId: students[0].id, status: "graded", score: 56, maxScore: 70 } });
  await db.submission.create({ data: { ...base, studentId: students[1].id, status: "graded", score: 60, maxScore: 70 } });
  // pulled back by the teacher on purpose: not waiting to be released
  await db.submission.create({ data: { ...base, studentId: students[2].id, status: "graded", score: 30, maxScore: 70, releaseSuppressedAt: new Date() } });

  const teacherId = (await db.user.findUniqueOrThrow({ where: { email: "teacher1@finsim.edu.cn" } })).id;
  const visible = { deletedAt: null, OR: [{ task: { creatorId: teacherId } },
    { taskInstance: { course: { deletedAt: null, OR: [{ createdBy: teacherId }, { teachers: { some: { teacherId } } }] } } }] };
  // 待公布 uses the same scope as who may release them (Codex review on #53)
  const releasable = { deletedAt: null, OR: [{ taskInstanceId: null, task: { creatorId: teacherId } },
    { taskInstance: { createdBy: teacherId, OR: [{ courseId: null }, { course: { deletedAt: null } }] } },
    { taskInstance: { course: { deletedAt: null, OR: [{ createdBy: teacherId }, { teachers: { some: { teacherId } } }] } } }] };
  const pending = await db.submission.count({ where: { ...visible, status: { in: ["submitted", "grading"] } } });
  const unreleased = await db.submission.count({ where: { ...releasable, status: "graded", releasedAt: null, releaseSuppressedAt: null } });
  expect(unreleased).toBeGreaterThanOrEqual(2);

  await teacher.goto("/teacher/dashboard");
  const card = teacher.getByRole("button", { name: "需审核：查看待公布的成绩" });
  await expect(card).toContainText(`待公布 ${unreleased}`, { timeout: 30_000 });
  await expect(card).toContainText(String(pending + unreleased));
  // The pulled-back one is not in the count, but the card says there is graded work that will not go out by itself.
  await expect(card).toContainText("份不会自动公布");
  await card.click();
  const heldNote = teacher.getByTestId("held-unreleased-note");
  await expect(heldNote).toContainText("不会自动公布");
  await expect(heldNote.locator("li").filter({ hasText: instance.title })).toContainText("1 份");
  await expect(heldNote.locator("li").filter({ hasText: instance.title }).getByRole("link", { name: "去逐份公布" })).toHaveAttribute("href", `/teacher/instances/${instance.id}?tab=submissions`);

  const group = teacher.locator("section").filter({ hasText: instance.title }).filter({ hasText: "份待公布" });
  await expect(group).toContainText("2 份待公布");
  await group.getByRole("button", { name: "公布这 2 份" }).click();
  await expect(teacher.getByRole("alertdialog")).toContainText("确认公布 2 份成绩？");
  await teacher.getByRole("button", { name: "确认公布" }).click();
  await expect(teacher.locator("[data-sonner-toast]").first()).toContainText("已公布 2 份成绩", { timeout: 15_000 });

  const after = await db.submission.findMany({ where: { taskInstanceId: instance.id }, orderBy: { score: "asc" }, select: { score: true, releasedAt: true } });
  expect(after.map((s) => [Number(s.score), s.releasedAt !== null])).toEqual([[30, false], [56, true], [60, true]]);
  // The sheet stays open with what is left to release; the card behind it counts two fewer.
  const sheet = teacher.getByRole("dialog", { name: "待公布的成绩" });
  await expect(sheet).toContainText(unreleased - 2 > 0 ? `共 ${unreleased - 2} 份` : "没有可以一键公布的成绩", { timeout: 15_000 });
  await teacher.keyboard.press("Escape");
  await expect(card).toContainText(String(pending + unreleased - 2), { timeout: 15_000 });
});

// 撤销批改 used to leave the "teacher pulled the release back" mark on the submission, so the new grade never reached the
// student: automatic release skipped it, 一键公布 skipped it and the dashboard did not list it. Now the new grade follows
// the task's release setting. Work whose release the teacher really pulled back, and work already stuck before the fix
// (same mark in the database), stays held: nothing releases it automatically, the teacher is told how many there are
// and releases them one by one.
// Run (see README.md in this folder): npx playwright test --config=playwright.pilot.config.ts tests/e2e/pilot/review-release.spec.ts
test("after 撤销批改 the new grade follows the task's release setting; pulled-back and already-stuck work stays held and is shown to the teacher", async ({ pilot, browser }) => {
  test.setTimeout(5 * 60_000);
  const { db, teacher, student } = pilot;
  const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "fixed" }, quizQuestions: [{ type: "short_answer", prompt: "说明风险与收益的关系。", correctAnswer: "预期收益通常与风险相关。", points: 3, order: 0 }] });
  await api(teacher.request, "patch", `/api/lms/task-instances/${instance.id}/release-config`, { releaseMode: "auto", autoReleaseAt: null });
  const notices = (userId: string) => db.notification.count({ where: { userId, type: "grade_released" } });
  const others = await db.user.findMany({ where: { classId: pilot.classId, role: "student", id: { not: pilot.studentId } }, orderBy: { email: "asc" }, select: { id: true, name: true }, take: 2 });
  expect(others.length).toBe(2);

  // A real hand-in on an automatic-release task: the AI grades it and the student sees it at once.
  // Notices are written right after the grade is released, not in the same step, so each count waits for its own.
  const noticesAtStart = await notices(pilot.studentId);
  await student.goto(`/tasks/${instance.id}`);
  await student.getByPlaceholder("请输入你的答案...").fill("预期收益通常与风险相关，不能把高收益视作保本承诺。");
  await student.getByRole("button", { name: "提交答卷", exact: true }).click();
  const first = await gradeRow(pilot, instance.id);
  expect(first.releasedAt).not.toBeNull();
  await expect.poll(() => notices(pilot.studentId), { timeout: 15_000 }).toBe(noticesAtStart + 1);

  // One whose release the teacher pulls back, and one already stuck before the fix (graded, marked, not released).
  const quizRow = (studentId: string, data: Record<string, unknown>) => db.submission.create({ data: {
    taskId: instance.taskId, taskInstanceId: instance.id, taskType: "quiz", studentId, status: "graded", score: 2, maxScore: 3, gradedAt: new Date(), submittedAt: new Date(),
    quizSubmission: { create: { answers: [], evaluation: { totalScore: 2, maxScore: 3, feedback: "测验已完成", quizBreakdown: [] } } }, ...data,
  } });
  const pulled = await quizRow(others[0].id, { releasedAt: new Date() });
  const stuck = await quizRow(others[1].id, { releaseSuppressedAt: new Date(Date.now() - 86400_000) });
  await api(teacher.request, "post", `/api/submissions/${pulled.id}/release`, { released: false });

  // The task page says how many will not go out by themselves without opening any student.
  await teacher.goto(`/teacher/instances/${instance.id}`);
  await teacher.getByRole("tab", { name: /提交列表/ }).click();
  await expect(teacher.getByTestId("progress-held-back")).toContainText("2 份不会自动公布", { timeout: 30_000 });
  const col = (key: string) => teacher.getByTestId(`progress-group-${key}`);
  await expect(col("releasable").getByTestId("held-back-badge")).toHaveCount(2);
  await expect(col("releasable").getByTestId("held-back-note")).toContainText("2 份不会自动公布，要逐份点「公布」");

  // 撤销批改 on the released one: the dialog says the new grade goes out by the task's setting.
  await col("released").locator(`[data-submission-id="${first.id}"]`).getByRole("button", { name: "复评" }).click();
  await teacher.getByRole("dialog").getByRole("button", { name: "撤销批改", exact: true }).click();
  await expect(teacher.getByTestId("ungrade-effect")).toContainText("这个任务是自动公布，AI 批完或你打完分，学生很快就能看到");
  await teacher.getByRole("button", { name: "确认撤销" }).click();
  await expect.poll(async () => (await db.submission.findUniqueOrThrow({ where: { id: first.id } })).status, { timeout: 15_000 }).toBe("submitted");
  const ungraded = await db.submission.findUniqueOrThrow({ where: { id: first.id } });
  expect([ungraded.releasedAt, ungraded.releaseSuppressedAt]).toEqual([null, null]);
  expect((await api(student.request, "get", `/api/submissions/${first.id}`)).score).toBeNull();

  // AI 不会再批撤销了的这份：概览里算老师要做的事，点「开始」找得到它
  await teacher.goto(`/teacher/instances/${instance.id}`);
  await expect(teacher.getByText("撤销了批改 1 份")).toBeVisible({ timeout: 30_000 });
  await expect(teacher.getByText(/份 AI 还在批改/)).toHaveCount(0);
  await teacher.getByRole("button", { name: "开始", exact: true }).click();
  await expect(col("unscored").locator(`[data-submission-id="${first.id}"]`).getByRole("button", { name: "批改", exact: true })).toBeVisible();

  // The AI grades again: released at once, the student sees the score and gets exactly one new notice.
  await api(teacher.request, "post", `/api/submissions/${first.id}/retry-grade`);
  const again = await gradeRow(pilot, instance.id);
  expect(again.id).toBe(first.id);
  expect(again.releasedAt).not.toBeNull();
  expect(again.releaseSuppressedAt).toBeNull();
  expect(Number((await api(student.request, "get", `/api/submissions/${first.id}`)).score)).toBe(Number(again.score));
  await expect.poll(() => notices(pilot.studentId), { timeout: 15_000 }).toBe(noticesAtStart + 2);

  // 撤销批改 on the pulled-back one: the dialog says it stays held; after the teacher grades it again it is still held.
  await teacher.reload();
  await teacher.getByRole("tab", { name: /提交列表/ }).click();
  await col("releasable").locator(`[data-submission-id="${pulled.id}"]`).getByRole("button", { name: "复评" }).click({ timeout: 30_000 });
  await teacher.getByRole("dialog").getByRole("button", { name: "撤销批改", exact: true }).click();
  await expect(teacher.getByTestId("ungrade-effect")).toContainText("重新出分后仍不会自动公布，要你单独点「公布」");
  await teacher.getByRole("button", { name: "确认撤销" }).click();
  await expect.poll(async () => (await db.submission.findUniqueOrThrow({ where: { id: pulled.id } })).status, { timeout: 15_000 }).toBe("submitted");
  expect((await db.submission.findUniqueOrThrow({ where: { id: pulled.id } })).releaseSuppressedAt).not.toBeNull();
  await api(teacher.request, "post", `/api/submissions/${pulled.id}/grade`, { score: 1, maxScore: 3 });

  // Neither the scheduled automatic release nor a batch release sends the two held ones; no notices either.
  const heldNotices = [await notices(others[0].id), await notices(others[1].id)];
  const admin = await login(browser, "admin@finsim.edu.cn");
  try {
    const swept = await admin.request.post("/api/cron/release-submissions", { timeout: 100_000 });
    expect(swept.ok(), await swept.text()).toBeTruthy();
  } finally {
    await admin.context().close();
  }
  const batch = await api(teacher.request, "post", "/api/submissions/batch-release", { submissionIds: [pulled.id, stuck.id], released: true });
  expect(batch.released).toBe(0);
  for (const id of [pulled.id, stuck.id]) expect((await db.submission.findUniqueOrThrow({ where: { id } })).releasedAt).toBeNull();
  expect([await notices(others[0].id), await notices(others[1].id)]).toEqual(heldNotices);

  // The teacher still sees both and releases the stuck one with its own 公布 button.
  await teacher.reload();
  await teacher.getByRole("tab", { name: /提交列表/ }).click();
  await expect(teacher.getByTestId("progress-held-back")).toContainText("2 份不会自动公布", { timeout: 30_000 });
  await col("releasable").locator(`[data-submission-id="${stuck.id}"]`).getByRole("button", { name: "公布", exact: true }).click();
  await expect.poll(async () => (await db.submission.findUniqueOrThrow({ where: { id: stuck.id } })).releasedAt, { timeout: 15_000 }).not.toBeNull();
  await expect.poll(() => notices(others[1].id), { timeout: 15_000 }).toBe(heldNotices[1] + 1);
  await expect(teacher.getByTestId("progress-held-back")).toContainText("1 份不会自动公布", { timeout: 15_000 });
  expect(await notices(pilot.studentId)).toBe(noticesAtStart + 2);
});

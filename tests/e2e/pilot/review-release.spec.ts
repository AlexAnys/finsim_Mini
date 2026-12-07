import { test, expect, createPublished } from "./fixtures";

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
  await card.click();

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
  await expect(sheet).toContainText(unreleased - 2 > 0 ? `共 ${unreleased - 2} 份` : "没有待公布的成绩", { timeout: 15_000 });
  await teacher.keyboard.press("Escape");
  await expect(card).toContainText(String(pending + unreleased - 2), { timeout: 15_000 });
});

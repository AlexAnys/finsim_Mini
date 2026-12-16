import { randomUUID } from "node:crypto";
import { test, expect, api, createPublished, gradeRow } from "./fixtures";

const essay = (prompt: string) => ({
  taskType: "subjective",
  subjectiveConfig: { prompt },
  scoringCriteria: [{ name: "完整性", maxPoints: 10, order: 0 }],
});

test("students only see and submit tasks assigned to their group; drafts never reach them", async ({ pilot }) => {
  const { db, teacher, student } = pilot;
  const me = await api(teacher.request, "get", "/api/users/me");
  const draft = await createPublished(pilot, essay("草稿题干"));
  await db.taskInstance.update({ where: { id: draft.id }, data: { status: "draft", title: "DRAFTMARK-" + pilot.prefix } });
  const group = await db.studentGroup.create({ data: { teacherId: me.id, classId: pilot.classId, name: "不含该学生的小组", type: "manual" } });
  const grouped = await createPublished(pilot, essay("分组题干"));
  await db.taskInstance.update({ where: { id: grouped.id }, data: { groupIds: [group.id], title: "GROUPMARK-" + pilot.prefix } });
  const buildDraft = await db.taskBuildDraft.create({ data: {
    courseId: pilot.courseId, chapterId: pilot.chapterId, sectionId: pilot.sectionId, taskType: "quiz", title: "BUILDMARK",
    status: "ready", createdBy: me.id, draftPayload: { questions: [{ prompt: "BUILDPAYLOADMARK", answerKey: "B" }] },
  } });
  try {
    const course = await student.request.get(`/api/lms/courses/${pilot.courseId}`);
    expect(course.status()).toBe(200);
    const courseText = await course.text();
    expect(courseText).not.toContain("DRAFTMARK");
    expect(courseText).not.toContain("BUILDMARK");
    expect(courseText).not.toContain("BUILDPAYLOADMARK");
    expect(courseText).not.toContain("GROUPMARK");
    expect(await (await student.request.get("/api/lms/dashboard/summary")).text()).not.toContain("GROUPMARK");
    expect(await (await student.request.get(`/api/lms/task-instances?courseId=${pilot.courseId}`)).text()).not.toContain("GROUPMARK");
    expect((await student.request.get(`/api/lms/task-instances/${grouped.id}`)).status()).toBe(403);

    const full = await api(teacher.request, "get", `/api/lms/task-instances/${grouped.id}`);
    const submit = await student.request.post("/api/submissions", { data: {
      requestId: randomUUID(), taskType: "subjective", taskId: full.taskId, taskInstanceId: grouped.id, taskVersion: full.contentVersion, textAnswer: "我不在这个小组里",
    } });
    expect(submit.status()).toBe(403);

    // 老师仍能在课程里看到草稿和小组任务
    const teacherCourse = await (await teacher.request.get(`/api/lms/courses/${pilot.courseId}`)).text();
    expect(teacherCourse).toContain("DRAFTMARK");
    expect(teacherCourse).toContain("GROUPMARK");
  } finally {
    await db.taskBuildDraft.delete({ where: { id: buildDraft.id } });
    await db.submission.deleteMany({ where: { taskInstanceId: grouped.id } });
    await db.taskInstance.update({ where: { id: grouped.id }, data: { groupIds: [] } });
    await db.studentGroup.delete({ where: { id: group.id } });
  }
});

test("a released quiz never shows the correct answer when the teacher turned it off", async ({ pilot }) => {
  const { teacher, student } = pilot;
  const question = { type: "single_choice", prompt: "分散投资的主要作用？", options: [{ id: "A", text: "分散风险" }, { id: "B", text: "保证盈利" }], correctOptionIds: ["A"], points: 2, difficulty: 1, order: 0 };
  const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "fixed", showCorrectAnswer: false }, quizQuestions: [question] });
  const full = await api(teacher.request, "get", `/api/lms/task-instances/${instance.id}`);
  const submit = await student.request.post("/api/submissions", { data: {
    requestId: randomUUID(), taskType: "quiz", taskId: full.taskId, taskInstanceId: instance.id, taskVersion: full.contentVersion,
    answers: [{ questionId: full.taskSnapshot.quizQuestions[0].id, selectedOptionIds: ["B"] }],
  } });
  expect(submit.status()).toBe(201);
  const row = await gradeRow(pilot, instance.id);
  await api(teacher.request, "post", `/api/submissions/${row.id}/release`, { released: true });
  const seen = await (await student.request.get(`/api/submissions/${row.id}`)).text();
  expect(seen).not.toMatch(/正确答案[:：]\s*A/);
  expect(seen).toContain("回答有误");
  // 老师那边照常能看到
  expect(await (await teacher.request.get(`/api/submissions/${row.id}`)).text()).toMatch(/正确答案[:：]\s*A/);
});

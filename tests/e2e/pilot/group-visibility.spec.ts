import { randomUUID } from "node:crypto";
import { test, expect, api, createPublished, gradeRow, objectiveQuestion } from "./fixtures";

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

test("an adaptive quiz whose time runs out mid-question ends cleanly and is handed in by itself", async ({ pilot }) => {
  const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "adaptive", maxQuestions: 2, startDifficulty: 1, difficultyStep: 1, timeLimitMinutes: 5 }, quizQuestions: Array.from({ length: 3 }, (_, i) => objectiveQuestion(`限时第${i + 1}题：分散投资的作用？`, i)) });
  await pilot.student.goto(`/tasks/${instance.id}`);
  await pilot.student.getByRole("radio", { name: /分散风险/ }).check();
  await pilot.student.getByRole("button", { name: "提交本题", exact: true }).click();
  await expect(pilot.student.getByText(/第 2 题/)).toBeVisible();
  // 做第二题时时间到了：不用学生再点「提交答卷」，到时间自动交
  await pilot.db.quizAttempt.updateMany({ where: { taskInstanceId: instance.id }, data: { createdAt: new Date(Date.now() - 10 * 60_000) } });
  await pilot.student.getByRole("radio", { name: /分散风险/ }).check();
  await pilot.student.getByRole("button", { name: "提交本题", exact: true }).click();
  await expect(pilot.student.getByText("测验已提交")).toBeVisible();
  const row = await gradeRow(pilot, instance.id);
  expect(row.status).toBe("graded");
  const attempt = await pilot.db.quizAttempt.findFirstOrThrow({ where: { taskInstanceId: instance.id } });
  expect(attempt.completedAt).not.toBeNull();
  expect(attempt.answers as unknown[]).toHaveLength(1);
});

test("when the countdown reaches zero the current answer is sent, even if the network drops once, and the quiz is handed in", async ({ pilot }) => {
  const { student, db } = pilot;
  const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "adaptive", maxQuestions: 2, startDifficulty: 1, difficultyStep: 1, timeLimitMinutes: 5 }, quizQuestions: Array.from({ length: 3 }, (_, i) => objectiveQuestion(`到点第${i + 1}题：分散投资的作用？`, i)) });
  await student.goto(`/tasks/${instance.id}`);
  await expect(student.getByRole("radio", { name: /分散风险/ })).toBeVisible();
  // 只剩 20 秒
  await db.quizAttempt.updateMany({ where: { taskInstanceId: instance.id }, data: { createdAt: new Date(Date.now() - 5 * 60_000 + 20_000) } });
  await student.reload();
  let dropped = 0;
  await student.route("**/api/lms/quiz-questions/*/check", (route) => { dropped++; return route.abort(); }, { times: 1 });
  await student.getByRole("radio", { name: /分散风险/ }).check();
  // 之后学生什么都不点
  await expect(student.getByText("测验已提交")).toBeVisible({ timeout: 60_000 });
  expect(dropped).toBe(1);
  const attempt = await db.quizAttempt.findFirstOrThrow({ where: { taskInstanceId: instance.id }, include: { submission: true } });
  expect(attempt.answers).toMatchObject([{ correct: true }]);
  expect(attempt.submission).not.toBeNull();

  // 交过以后再开一次、答一题就走：时间过了也不会自动交上去盖掉原来的成绩
  await student.goto(`/tasks/${instance.id}`);
  const redo = student.getByRole("button", { name: "再做一次", exact: true });
  const radio = student.getByRole("radio", { name: /分散风险/ });
  await expect(redo.or(radio)).toBeVisible();
  if (await redo.isVisible()) {
    await redo.click();
    await student.getByRole("alertdialog").getByRole("link", { name: "再做一次", exact: true }).click();
  }
  await radio.check();
  await student.getByRole("button", { name: "提交本题", exact: true }).click();
  await expect(student.getByText(/第 2 题/)).toBeVisible();
  await db.quizAttempt.updateMany({ where: { taskInstanceId: instance.id, submission: null }, data: { createdAt: new Date(Date.now() - 10 * 60_000) } });
  await student.reload();
  await expect(student.getByText(/你之前交过一份/)).toBeVisible();
  expect(await db.submission.count({ where: { taskInstanceId: instance.id, deletedAt: null } })).toBe(1);
});

test("a timed adaptive quiz opened but never answered starts over; one finished early is handed in by itself when time runs out", async ({ pilot }) => {
  const { student, db } = pilot;
  const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "adaptive", maxQuestions: 1, startDifficulty: 1, difficultyStep: 1, timeLimitMinutes: 5 }, quizQuestions: Array.from({ length: 2 }, (_, i) => objectiveQuestion(`提前答完第${i + 1}题：分散投资的作用？`, i)) });
  const startedAgo = (ms: number) => db.quizAttempt.updateMany({ where: { taskInstanceId: instance.id }, data: { createdAt: new Date(Date.now() - ms) } });
  await student.goto(`/tasks/${instance.id}`);
  const radio = student.getByRole("radio", { name: /分散风险/ });
  await expect(radio).toBeVisible();
  // 只是点进来看看，一题没答就过了时间：再打开重新开始，不会交一份 0 分
  await startedAgo(10 * 60_000);
  await student.reload();
  await expect(radio).toBeVisible();
  expect(await db.submission.count({ where: { taskInstanceId: instance.id } })).toBe(0);
  // 还剩 20 秒时答完，停在报告页不点「提交答卷」
  await startedAgo(5 * 60_000 - 20_000);
  await student.reload();
  await radio.check();
  await student.getByRole("button", { name: "提交本题", exact: true }).click();
  await expect(student.getByText(/到时间会自动交/)).toBeVisible();
  await expect(student.getByText("测验已提交")).toBeVisible({ timeout: 40_000 });
  expect(await db.submission.count({ where: { taskInstanceId: instance.id } })).toBe(1);
});

test("reopened after time ran out: handed in by itself before the due date; after it, the student is told about the 20% first", async ({ pilot }) => {
  const { student, db } = pilot;
  // 答完一题就离开，过了测验时间再打开
  const leaveAndReopen = async (name: string, dueIn: number) => {
    const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "adaptive", maxQuestions: 2, startDifficulty: 1, difficultyStep: 1, timeLimitMinutes: 5 }, quizQuestions: Array.from({ length: 3 }, (_, i) => objectiveQuestion(`${name}第${i + 1}题：分散投资的作用？`, i)) });
    await student.goto(`/tasks/${instance.id}`);
    await student.getByRole("radio", { name: /分散风险/ }).check();
    await student.getByRole("button", { name: "提交本题", exact: true }).click();
    await expect(student.getByText(/第 2 题/)).toBeVisible();
    await student.goto("/tasks");
    await db.quizAttempt.updateMany({ where: { taskInstanceId: instance.id }, data: { createdAt: new Date(Date.now() - 10 * 60_000) } });
    await db.taskInstance.update({ where: { id: instance.id }, data: { dueAt: new Date(Date.now() + dueIn) } });
    await student.goto(`/tasks/${instance.id}`);
    return instance.id as string;
  };
  const penaltyOf = async (id: string) => ((await db.quizSubmission.findFirstOrThrow({ where: { submission: { taskInstanceId: id } } })).evaluation as { latePenalty: unknown }).latePenalty;
  const onTime = await leaveAndReopen("没截止", 60 * 60_000);
  await expect(student.getByText("测验已提交")).toBeVisible();
  await gradeRow(pilot, onTime);
  expect(await penaltyOf(onTime)).toMatchObject({ applied: false });

  const late = await leaveAndReopen("已截止", -60_000);
  await expect(student.getByText("已过期 · 迟交扣 20%", { exact: true })).toBeVisible();
  await expect(student.getByText("现在交按迟交算，会扣 20%", { exact: false })).toBeVisible();
  // 等一会儿也不会自己交上去；点了才交
  await student.waitForTimeout(3_000);
  await expect(student.getByText("测验已提交")).toBeHidden();
  expect(await db.submission.count({ where: { taskInstanceId: late } })).toBe(0);
  await student.getByRole("button", { name: "提交答卷", exact: true }).click();
  await expect(student.getByText("测验已提交")).toBeVisible();
  await gradeRow(pilot, late);
  expect(await penaltyOf(late)).toMatchObject({ applied: true });
});

// 手机锁屏：页面还留着，时间过去了，页面自己的计时器却没走。只拨快页面看的钟，计时器照旧等原来剩下的时间
for (const [where, maxQuestions] of [["a question", 2], ["the report", 1]] as const) {
  test(`phone locked on ${where} until time ran out: handed in by itself on waking, and the student is told about the 20% only when it is late`, async ({ pilot }) => {
    const { student, db } = pilot;
    for (const [name, dueIn, late] of [["没截止", 60, false], ["已截止", 7, true]] as const) {
      const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "adaptive", maxQuestions, startDifficulty: 1, difficultyStep: 1, timeLimitMinutes: 5 }, quizQuestions: Array.from({ length: 3 }, (_, i) => objectiveQuestion(`${name}第${i + 1}题：分散投资的作用？`, i)) });
      const minutesFromNow = (minutes: number) => new Date(Date.now() + minutes * 60_000);
      await db.taskInstance.update({ where: { id: instance.id }, data: { dueAt: minutesFromNow(dueIn) } });
      await student.goto(`/tasks/${instance.id}`);
      await student.getByRole("radio", { name: /分散风险/ }).check();
      await student.getByRole("button", { name: "提交本题", exact: true }).click();
      await expect(student.getByText(maxQuestions === 1 ? /到时间会自动交/ : /第 2 题/)).toBeVisible();
      // 锁屏 10 分钟再亮：服务器上的开始时间和截止时间一起往前挪，等于过去了 10 分钟
      await db.quizAttempt.updateMany({ where: { taskInstanceId: instance.id }, data: { createdAt: minutesFromNow(-10) } });
      await db.taskInstance.update({ where: { id: instance.id }, data: { dueAt: minutesFromNow(dueIn - 10) } });
      await student.evaluate(() => { const real = Date.now.bind(Date); Date.now = () => real() + 10 * 60_000; });
      // 提示只出现一次；没截止的不提扣分
      await expect(student.getByText(/时间到了，正在自动交卷/)).toHaveText(late ? "时间到了，正在自动交卷。作业已经截止，按迟交扣 20%" : "时间到了，正在自动交卷");
      await expect(student.getByText("测验已提交")).toBeVisible();
      await gradeRow(pilot, instance.id);
      expect((await db.quizSubmission.findFirstOrThrow({ where: { submission: { taskInstanceId: instance.id } } })).evaluation).toMatchObject({ latePenalty: { applied: late } });
    }
  });
}

test("a one-attempt adaptive quiz finished but not handed in can still be handed in from another device", async ({ pilot }) => {
  const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "adaptive", maxQuestions: 2, startDifficulty: 1, difficultyStep: 1 }, quizQuestions: Array.from({ length: 3 }, (_, i) => objectiveQuestion(`换设备第${i + 1}题：分散投资的作用？`, i)) });
  await pilot.db.taskInstance.update({ where: { id: instance.id }, data: { attemptsAllowed: 1 } });
  await pilot.student.goto(`/tasks/${instance.id}`);
  for (const n of [1, 2]) {
    await expect(pilot.student.getByText(new RegExp(`第 ${n} 题`))).toBeVisible();
    await pilot.student.getByRole("radio", { name: /分散风险/ }).check();
    await pilot.student.getByRole("button", { name: "提交本题", exact: true }).click();
  }
  await expect(pilot.student.getByRole("button", { name: "提交答卷", exact: true })).toBeVisible();
  // 没点交卷就离开；换一台设备（浏览器里没有这次作答的编号）再打开
  await pilot.student.evaluate(() => localStorage.clear());
  await pilot.student.reload();
  await pilot.student.getByRole("button", { name: "提交答卷", exact: true }).click();
  const row = await gradeRow(pilot, instance.id);
  expect(row.status).toBe("graded");
  const attempts = await pilot.db.quizAttempt.findMany({ where: { taskInstanceId: instance.id } });
  expect(attempts).toHaveLength(1);
  expect(attempts[0].answers as unknown[]).toHaveLength(2);
});

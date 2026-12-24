import { test, expect, createPublished, api } from "./fixtures";

// What the teacher saves in the grading drawer is what the student sees after release: no leftovers of an AI grading
// that failed, the dimension scores the teacher set, and a quiz (no dimensions) keeps its score instead of becoming 0/100.
test("a hand-graded score reaches the student without leftovers of the failed AI grading", async ({ pilot }) => {
  const { db, teacher, student } = pilot;
  const instance = await createPublished(pilot, {
    taskType: "subjective", subjectiveConfig: { prompt: "写一份家庭预算" },
    scoringCriteria: [{ name: "完整性", maxPoints: 60, order: 0 }, { name: "表达", maxPoints: 40, order: 1 }],
  });
  const criteria = await db.scoringCriterion.findMany({ where: { taskId: instance.taskId }, orderBy: { order: "asc" } });
  const failed = await db.submission.create({ data: {
    taskId: instance.taskId, taskInstanceId: instance.id, taskType: "subjective", studentId: pilot.studentId, status: "failed", score: 0, maxScore: 100,
    subjectiveSubmission: { create: { textAnswer: "每月结余三千元", evaluation: {
      totalScore: 0, maxScore: 100, feedback: "AI 批改暂未完成，请联系老师手动批改。", failureReason: "AI_TIMEOUT",
      rubricBreakdown: criteria.map((c) => ({ criterionId: c.id, score: 0, maxScore: c.maxPoints, comment: "批改失败" })) } } },
  } });

  await teacher.goto(`/teacher/instances/${instance.id}`);
  await teacher.getByRole("tab", { name: /提交列表/ }).click();
  await teacher.getByRole("button", { name: "手动批改" }).first().click();
  const drawer = teacher.getByRole("dialog");
  await expect(drawer.getByText("AI 没批成这一份")).toBeVisible({ timeout: 30_000 });
  const comment = drawer.getByPlaceholder("可选：写给学生的评语");
  await expect(comment).toHaveValue("");
  await drawer.locator('input[type="number"]').nth(0).fill("50");
  await drawer.locator('input[type="number"]').nth(1).fill("35");
  await comment.fill("预算列得清楚");
  await drawer.getByRole("button", { name: "保存", exact: true }).click();
  await expect.poll(async () => Number((await db.submission.findUniqueOrThrow({ where: { id: failed.id } })).score)).toBe(85);

  await api(teacher.request, "post", `/api/submissions/${failed.id}/release`, { released: true });
  const seen = await api(student.request, "get", `/api/submissions/${failed.id}`);
  expect(JSON.stringify(seen.subjectiveSubmission.evaluation)).not.toMatch(/联系老师|暂未完成|批改失败|AI_TIMEOUT/);
  expect(seen.subjectiveSubmission.evaluation).toMatchObject({ totalScore: 85, feedback: "预算列得清楚", rubricBreakdown: [{ score: 50 }, { score: 35 }] });
  await student.goto(`/grades?focus=${failed.id}`);
  await expect(student.getByText("预算列得清楚").first()).toBeVisible({ timeout: 30_000 });
  await expect(student.locator("main")).not.toContainText(/联系老师|暂未完成|批改失败/);
});

test("opening a graded quiz and saving keeps its score", async ({ pilot }) => {
  const { db, teacher } = pilot;
  const instance = await createPublished(pilot, {
    taskType: "quiz", quizConfig: { mode: "fixed" },
    quizQuestions: [0, 1].map((order) => ({ type: "short_answer", prompt: `说明分散投资的作用（${order + 1}）`, correctAnswer: "降低非系统性风险", correctOptionIds: [], points: 2, order })),
  });
  const quiz = await db.submission.create({ data: {
    taskId: instance.taskId, taskInstanceId: instance.id, taskType: "quiz", studentId: pilot.studentId, status: "graded", score: 3, maxScore: 4, gradedAt: new Date(),
    quizSubmission: { create: { answers: [], evaluation: { totalScore: 3, maxScore: 4, feedback: "测验已完成，原始得分 3/4", quizBreakdown: [] } } },
  } });
  await teacher.goto(`/teacher/instances/${instance.id}`);
  await teacher.getByRole("tab", { name: /提交列表/ }).click();
  await teacher.getByRole("button", { name: "复评" }).first().click();
  const drawer = teacher.getByRole("dialog");
  await expect(drawer.getByLabel("总分")).toHaveValue("3", { timeout: 30_000 });
  // The floating 「反馈」 button stays usable but never sits on the drawer, whose save buttons are in the same corner.
  // Not by role: an open dialog marks everything outside it as hidden, though the button still works.
  const feedback = teacher.locator('button.fixed[aria-label="反馈"]');
  await expect(async () => {
    const [button, panel] = [await feedback.boundingBox(), await drawer.boundingBox()];
    expect(button!.x + button!.width).toBeLessThanOrEqual(panel!.x);
  }).toPass({ timeout: 10_000 });
  await teacher.setViewportSize({ width: 1100, height: 720 });
  await expect(feedback).toBeHidden();
  await teacher.setViewportSize({ width: 1280, height: 720 });
  await drawer.getByRole("button", { name: "保存", exact: true }).click();
  await expect(drawer).toBeHidden({ timeout: 15_000 });
  const after = await db.submission.findUniqueOrThrow({ where: { id: quiz.id } });
  expect([Number(after.score), Number(after.maxScore)]).toEqual([3, 4]);
});

test("an unchanged save keeps a late submission's score, and a cleared comment stays cleared", async ({ pilot }) => {
  const { db, teacher, student } = pilot;
  const instance = await createPublished(pilot, {
    taskType: "subjective", subjectiveConfig: { prompt: "写一份家庭预算" },
    scoringCriteria: [{ name: "完整性", maxPoints: 60, order: 0 }, { name: "表达", maxPoints: 40, order: 1 }],
  });
  const criteria = await db.scoringCriterion.findMany({ where: { taskId: instance.taskId }, orderBy: { order: "asc" } });
  const late = await db.submission.create({ data: {
    taskId: instance.taskId, taskInstanceId: instance.id, taskType: "subjective", studentId: pilot.studentId, status: "graded", score: 68, maxScore: 100, gradedAt: new Date(),
    subjectiveSubmission: { create: { textAnswer: "每月结余三千元", evaluation: {
      totalScore: 68, maxScore: 100, feedback: "思路清楚\n已应用迟交扣分 20%，原始得分 85，扣除 17 分，最终得分 68。",
      latePenalty: { applied: true, rate: 0.2, originalScore: 85, penaltyAmount: 17, adjustedScore: 68, label: "迟交扣分" },
      rubricBreakdown: [50, 35].map((score, i) => ({ criterionId: criteria[i].id, score, maxScore: criteria[i].maxPoints, comment: "" })) } } },
  } });
  const open = async () => {
    await teacher.goto(`/teacher/instances/${instance.id}`);
    await teacher.getByRole("tab", { name: /提交列表/ }).click();
    await teacher.getByRole("button", { name: "复评" }).first().click();
    return teacher.getByRole("dialog");
  };
  const read = async () => {
    const row = await db.submission.findUniqueOrThrow({ where: { id: late.id }, include: { subjectiveSubmission: true } });
    return { score: Number(row.score), feedback: (row.subjectiveSubmission?.evaluation as { feedback?: string }).feedback };
  };

  let drawer = await open();
  await expect(drawer.getByText("现在的得分是")).toContainText("68 / 100", { timeout: 30_000 });
  await drawer.getByPlaceholder("可选：写给学生的评语").fill("");
  await drawer.getByRole("button", { name: "保存", exact: true }).click();
  await expect(drawer).toBeHidden({ timeout: 15_000 });
  expect(await read()).toEqual({ score: 68, feedback: "" });

  drawer = await open();
  await drawer.getByRole("button", { name: "直接用合计 85" }).click({ timeout: 30_000 });
  await drawer.getByRole("button", { name: "保存", exact: true }).click();
  await expect(drawer).toBeHidden({ timeout: 15_000 });
  expect(await read()).toEqual({ score: 85, feedback: "" });

  // 已经出分的，改了某一项就按新的合计存
  drawer = await open();
  await expect(drawer.getByText("上次保存的评分")).toBeVisible({ timeout: 30_000 });
  await drawer.locator('input[type="number"]').nth(0).fill("40");
  await drawer.getByRole("button", { name: "保存", exact: true }).click();
  await expect(drawer).toBeHidden({ timeout: 15_000 });
  expect(await read()).toEqual({ score: 75, feedback: "" });
  await api(teacher.request, "post", `/api/submissions/${late.id}/release`, { released: true });
  const seen = await api(student.request, "get", `/api/submissions/${late.id}`);
  expect(seen.subjectiveSubmission.evaluation).not.toHaveProperty("latePenalty");
});

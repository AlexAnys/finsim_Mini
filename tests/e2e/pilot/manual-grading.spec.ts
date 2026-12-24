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
  // The floating 「反馈」 button stays usable but never sits on a drawer, whose save buttons are in the same corner.
  // Not by role: an open dialog marks everything outside it as hidden, though the button still works.
  const feedback = teacher.locator('button.fixed[aria-label="反馈"]');
  const drawer = teacher.getByRole("dialog");
  const clear = () => expect(async () => {
    const [button, panel] = [await feedback.boundingBox(), await drawer.boundingBox()];
    expect(button!.x + button!.width).toBeLessThanOrEqual(panel!.x);
  }).toPass({ timeout: 10_000 });
  await teacher.goto(`/teacher/instances/${instance.id}`);
  await teacher.getByRole("button", { name: "编辑配置" }).click();
  for (const width of [1440, 1280]) { await teacher.setViewportSize({ width, height: 720 }); await clear(); }
  await drawer.getByRole("button", { name: "取消" }).click();
  await expect(drawer).toBeHidden();
  await teacher.getByRole("tab", { name: /提交列表/ }).click();
  await teacher.getByRole("button", { name: "复评" }).first().click();
  await expect(drawer.getByLabel("总分")).toHaveValue("3", { timeout: 30_000 });
  await clear();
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

// AI 拿不准、交给老师复核的迟交作业：各维度显示的是扣分前的分，老师一个字没动就保存，不能把迟交分加回去。
test("saving a held late submission untouched keeps the late deduction; changing a score drops it, and the drawer says which before saving", async ({ pilot }) => {
  const { db, teacher, student } = pilot;
  const instance = await createPublished(pilot, {
    taskType: "subjective", subjectiveConfig: { prompt: "写一份家庭预算" },
    scoringCriteria: [{ name: "完整性", maxPoints: 60, order: 0 }, { name: "表达", maxPoints: 40, order: 1 }],
  });
  const criteria = await db.scoringCriterion.findMany({ where: { taskId: instance.taskId }, orderBy: { order: "asc" } });
  const latePenalty = { applied: true, rate: 0.2, originalScore: 85, penaltyAmount: 17, adjustedScore: 68, label: "迟交扣分 20%" };
  const feedback = "思路清楚\n已应用迟交扣分 20%，原始得分 85，扣除 17 分，最终得分 68。";
  const hold = { status: "graded", score: null, maxScore: 100, reviewReason: "AI 拿不准：引用核对不上", releasedAt: null } as const;
  const held = await db.submission.create({ data: {
    taskId: instance.taskId, taskInstanceId: instance.id, taskType: "subjective", studentId: pilot.studentId, ...hold, gradedAt: new Date(),
    subjectiveSubmission: { create: { textAnswer: "每月结余三千元", evaluation: {
      totalScore: 68, maxScore: 100, feedback, latePenalty,
      rubricBreakdown: [50, 35].map((score, i) => ({ criterionId: criteria[i].id, score, maxScore: criteria[i].maxPoints, comment: "" })) } } },
  } });
  const open = async () => {
    await teacher.goto(`/teacher/instances/${instance.id}`);
    await teacher.getByRole("tab", { name: /提交列表/ }).click();
    await teacher.getByRole("button", { name: "核对对话并评分" }).first().click();
    return teacher.getByRole("dialog");
  };
  const read = async () => {
    const row = await db.submission.findUniqueOrThrow({ where: { id: held.id }, include: { subjectiveSubmission: true } });
    return { score: Number(row.score), reviewReason: row.reviewReason, evaluation: row.subjectiveSubmission?.evaluation as Record<string, unknown> };
  };

  // 没动分数：保存前就写着会存成 68，保存后学生看到的迟交明细、分维度得分都对得上
  let drawer = await open();
  const note = () => drawer.getByTestId("late-save-note");
  await expect(note()).toContainText("保存后得分 68 / 100，已扣迟交 20%", { timeout: 30_000 });
  await expect(drawer.getByText("扣过迟交的得分是")).toContainText("68 / 100");
  await drawer.getByRole("button", { name: "保存", exact: true }).click();
  await expect(drawer).toBeHidden({ timeout: 15_000 });
  expect(await read()).toMatchObject({ score: 68, reviewReason: null, evaluation: { totalScore: 68, latePenalty, feedback } });
  await api(teacher.request, "post", `/api/submissions/${held.id}/release`, { released: true });
  const seen = await api(student.request, "get", `/api/submissions/${held.id}`);
  expect(seen.subjectiveSubmission.evaluation).toMatchObject({ totalScore: 68, latePenalty: { adjustedScore: 68, originalScore: 85 }, rubricBreakdown: [{ score: 50 }, { score: 35 }] });

  // 回到等复核：改了一项，说明跟着变；反悔可以改回去；最后按改过的保存就不再扣迟交分
  await db.submission.update({ where: { id: held.id }, data: hold });
  drawer = await open();
  await expect(note()).toContainText("保存后得分 68 / 100", { timeout: 30_000 });
  await drawer.locator('input[type="number"]').nth(0).fill("52");
  await expect(note()).toContainText("保存后得分 87 / 100，以你给的合计为准，不再扣迟交分");
  await drawer.getByRole("button", { name: "改回扣过迟交的 68" }).click();
  await expect(note()).toContainText("保存后得分 68 / 100，已扣迟交 20%");
  await expect(drawer.locator('input[type="number"]').nth(0)).toHaveValue("50");
  await drawer.locator('input[type="number"]').nth(0).fill("52");
  await drawer.getByRole("button", { name: "保存", exact: true }).click();
  await expect(drawer).toBeHidden({ timeout: 15_000 });
  const changed = await read();
  expect(changed).toMatchObject({ score: 87, evaluation: { totalScore: 87, feedback: "思路清楚", rubricBreakdown: [{ score: 52 }, { score: 35 }] } });
  expect(changed.evaluation).not.toHaveProperty("latePenalty");
});

test("typed grades are not thrown away: closing, skipping and leaving the page ask first, 反馈 keeps the drawer", async ({ pilot }) => {
  const { db, teacher } = pilot;
  const instance = await createPublished(pilot, {
    taskType: "quiz", quizConfig: { mode: "fixed" },
    quizQuestions: [{ type: "short_answer", prompt: "说明分散投资的作用", correctAnswer: "降低非系统性风险", correctOptionIds: [], points: 3, order: 0 }],
  });
  const quiz = await db.submission.create({ data: {
    taskId: instance.taskId, taskInstanceId: instance.id, taskType: "quiz", studentId: pilot.studentId, status: "graded", score: 2, maxScore: 3, gradedAt: new Date(),
    quizSubmission: { create: { answers: [], evaluation: { totalScore: 2, maxScore: 3, feedback: "原来的评语", quizBreakdown: [] } } },
  } });
  await teacher.goto(`/teacher/instances/${instance.id}`);
  await teacher.getByRole("tab", { name: /提交列表/ }).click();
  const drawer = teacher.locator("[data-grading-drawer]"), ask = teacher.getByRole("alertdialog");
  const total = drawer.getByLabel("总分"), comment = drawer.getByPlaceholder(/评语/);
  const open = async () => {
    await teacher.getByRole("button", { name: "复评" }).first().click();
    await expect(total).toHaveValue("2", { timeout: 30_000 });
  };

  // Nothing typed: closes at once, no question.
  await open();
  await teacher.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(ask).toHaveCount(0);

  await open();
  await total.fill("1");
  await comment.fill("新写的评语");
  const stillThere = async () => {
    await expect(ask).toHaveCount(0);
    await expect(total).toHaveValue("1");
    await expect(comment).toHaveValue("新写的评语");
  };
  for (const close of [
    () => teacher.keyboard.press("Escape"),
    () => drawer.getByRole("button", { name: "Close" }).click(),
    () => teacher.mouse.click(120, 300), // the dimmed page beside the drawer
    () => drawer.getByRole("button", { name: "跳过", exact: true }).click(),
  ]) {
    await close();
    await expect(ask).toContainText("填的内容还没保存");
    await ask.getByRole("button", { name: "继续批改", exact: true }).click();
    await stillThere();
  }

  // 反馈 opens on top of the drawer; 点选元素 and closing it leave the drawer as it was.
  await teacher.locator('button.fixed[aria-label="反馈"]').click();
  const feedback = teacher.getByRole("dialog").filter({ hasText: "反馈一下" });
  await expect(feedback).toBeVisible();
  await feedback.getByRole("button", { name: "点选元素" }).click();
  await expect(teacher.getByText("点选你想反馈的页面元素")).toBeVisible();
  await total.click();
  await expect(feedback).toBeVisible();
  await teacher.keyboard.press("Escape");
  await expect(feedback).toBeHidden();
  await stillThere();

  // Closing the browser tab: the browser asks.
  const asked = teacher.waitForEvent("dialog");
  await teacher.close({ runBeforeUnload: true });
  const leaving = await asked;
  expect(leaving.type()).toBe("beforeunload");
  await leaving.dismiss();
  await stillThere();

  // Leaving on purpose drops what was typed and saves nothing.
  await teacher.keyboard.press("Escape");
  await ask.getByRole("button", { name: "不保存，关掉", exact: true }).click();
  await expect(drawer).toBeHidden();
  expect(Number((await db.submission.findUniqueOrThrow({ where: { id: quiz.id } })).score)).toBe(2);
  await open();
  await expect(comment).toHaveValue("原来的评语");

  // Just saved and the next one is still loading: nothing is unsaved, so closing does not ask.
  const other = await db.user.findFirstOrThrow({ where: { classId: pilot.classId, role: "student", id: { not: pilot.studentId } }, select: { id: true } });
  const next = await db.submission.create({ data: { taskId: instance.taskId, taskInstanceId: instance.id, taskType: "quiz", studentId: other.id, status: "submitted", submittedAt: new Date(Date.now() - 3_600_000), createdAt: new Date(Date.now() - 3_600_000), quizSubmission: { create: { answers: [] } } } });
  await teacher.reload();
  await teacher.getByRole("tab", { name: /提交列表/ }).click();
  await open();
  await total.fill("1");
  const loadingNext = teacher.waitForRequest((r) => r.url().endsWith(`/api/submissions/${next.id}`));
  await teacher.route(`**/api/submissions/${next.id}`, async (route) => { await new Promise((done) => setTimeout(done, 3_000)); await route.continue().catch(() => {}); });
  await drawer.getByRole("button", { name: "保存 & 下一份", exact: true }).click();
  await loadingNext;
  await teacher.keyboard.press("Escape");
  await expect(drawer).toBeHidden({ timeout: 2_000 });
  await expect(ask).toHaveCount(0);
  expect(Number((await db.submission.findUniqueOrThrow({ where: { id: quiz.id } })).score)).toBe(1);
});

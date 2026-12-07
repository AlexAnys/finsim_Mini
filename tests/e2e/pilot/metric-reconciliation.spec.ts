import type { Page } from "@playwright/test";
import { test, expect, api, objectiveQuestion, type Pilot } from "./fixtures";
import { KNOWN_WRONG_NUMBERS } from "../infra/known-issues";

// Audit 5-6: the numbers a teacher reads must match what the database says. One class of 4 students:
// a 9-point quiz (3, 4, 3, 5), an essay everyone got 80 on, a task only 2 of 4 handed in (one of them twice),
// a task nobody handed in yet, and one essay graded last week. Each page is compared with the database.
// Numbers still wrong are listed in known-issues.ts; for those this asserts they still differ, so a fix must delist them.
function reconcile(id: string, shown: unknown, truth: unknown) {
  if (id in KNOWN_WRONG_NUMBERS) expect.soft(shown, `${id}：已列为已知问题，但现在对上了，请从 known-issues.ts 删掉`).not.toEqual(truth);
  else expect.soft(shown, `${id}：页面显示 ${JSON.stringify(shown)}，数据库是 ${JSON.stringify(truth)}`).toEqual(truth);
}

test("teacher pages show the same numbers as the database", async ({ pilot }) => {
  test.setTimeout(5 * 60_000);
  const { db, teacher } = pilot;
  const students = await db.user.findMany({ where: { classId: pilot.classId, role: "student" }, orderBy: { email: "asc" }, select: { id: true } });
  expect(students).toHaveLength(4);
  const rubric = { scoringCriteria: [{ name: "完整性", maxPoints: 100, order: 0 }] };
  const essayTask = (prompt: string) => ({ taskType: "subjective", subjectiveConfig: { prompt }, ...rubric });
  const quiz = await publish(pilot, "对账-测验", { taskType: "quiz", quizConfig: { mode: "fixed" },
    quizQuestions: [0, 1, 2].map((i) => ({ ...objectiveQuestion(`第${i + 1}题`, i), points: 3 })) });
  const essay = await publish(pilot, "对账-全班80", essayTask("写一份理财建议"));
  const partial = await publish(pilot, "对账-半数提交", essayTask("写一份预算"));
  const untouched = await publish(pilot, "对账-无人提交", essayTask("写一份总结"));

  const now = new Date();
  const lastWeek = new Date(startOfWeek(now).getTime() - 3 * 86_400_000);
  const hand = (instance: Published, taskType: string, student: number, score: number | null, maxScore: number, at = now) =>
    db.submission.create({ data: {
      studentId: students[student].id, taskId: instance.taskId, taskInstanceId: instance.id, taskType: taskType as "quiz",
      status: score === null ? "submitted" : "graded", score, maxScore: score === null ? null : maxScore,
      submittedAt: at, gradedAt: score === null ? null : at,
    } });
  for (const [i, score] of [3, 4, 3, 5].entries()) await hand(quiz, "quiz", i, score, 9);
  for (const i of [0, 1, 2, 3]) await hand(essay, "subjective", i, 80, 100);
  await hand(essay, "subjective", 2, 50, 100, lastWeek);
  await hand(partial, "subjective", 0, 80, 100);
  await hand(partial, "subjective", 1, 80, 100);
  await hand(partial, "subjective", 0, null, 100, new Date(now.getTime() + 1000));

  // Truth straight from the database, with the teacher's visibility rule (own tasks or courses they teach).
  const teacherId = (await db.user.findUniqueOrThrow({ where: { email: "teacher1@finsim.edu.cn" } })).id;
  const visible = { deletedAt: null, OR: [{ task: { creatorId: teacherId } },
    { taskInstance: { course: { deletedAt: null, OR: [{ createdBy: teacherId }, { teachers: { some: { teacherId } } }] } } }] };
  const thisWeekStart = startOfWeek(now);
  const truthThisWeek = await db.submission.count({ where: { ...visible, submittedAt: { gte: thisWeekStart } } });
  const graded = await db.submission.findMany({ where: { ...visible, status: "graded" }, select: { score: true, maxScore: true, gradedAt: true } });
  const pct = (rows: typeof graded) => rows.reduce((sum, r) => sum + (Number(r.score) / Number(r.maxScore)) * 100, 0) / rows.length;
  const inWeek = (from: Date, to: Date) => graded.filter((r) => r.gradedAt! >= from && r.gradedAt! < to);
  const truthDelta = Math.round((pct(inWeek(thisWeekStart, new Date(8.64e15))) - pct(inWeek(new Date(thisWeekStart.getTime() - 7 * 86_400_000), thisWeekStart))) * 10) / 10;
  expect(truthThisWeek).toBeGreaterThan(10); // the dashboard used to stop counting at 10

  // Teacher dashboard
  await teacher.goto("/teacher/dashboard");
  await expect(teacher.getByText("对账-半数提交").first()).toBeVisible({ timeout: 30_000 });
  reconcile("4-3 仪表盘「本周提交」", await kpi(teacher, "本周提交"), truthThisWeek);
  reconcile("4-9 仪表盘「较上周」", await deltaShown(teacher), truthDelta);
  const weak = teacher.locator("section").filter({ has: teacher.getByRole("heading", { name: "薄弱任务", exact: true }) });
  const weakRow = (id: string) => weak.locator("div").filter({ has: teacher.locator(`a[href*="${id}"]`) }).last();
  const quizRow = await weakRow(quiz.id).innerText();
  reconcile("4-4 薄弱任务里低于 60% 的人数", Number(/(\d+) 名学生/.exec(quizRow)?.[1]), 4);
  reconcile("4-4 均分 80 的任务不算薄弱", await weak.locator(`a[href*="${essay.id}"]`).count(), 0);
  reconcile("4-4 顶部薄弱任务数与下方列表", await weak.locator('a[href*="/teacher/instances/"]').count(), Math.min(3, await kpi(teacher, "薄弱任务")));
  const partialRow = await teacher.locator("div").filter({ hasText: "对账-半数提交" }).filter({ hasText: /完成度/ }).last().innerText();
  reconcile("4-8 任务列表完成度按人数", [/完成度 (\d+)%/.exec(partialRow)?.[1], /\((\d+\/\d+)\)/.exec(partialRow)?.[1]], ["50", "2/4"]);

  // Task detail and its analytics tab (the old insights page now lands there, audit D1): the quiz is out of 9
  await teacher.goto(`/teacher/instances/${quiz.id}`);
  await expect(teacher.getByText(/满分 \d+/).first()).toBeVisible({ timeout: 30_000 });
  reconcile("4-1 任务页头「满分」", Number(/满分 (\d+)/.exec(await teacher.getByText(/满分 \d+/).first().innerText())?.[1]), 9);
  await teacher.goto(`/teacher/instances/${partial.id}`);
  await expect(teacher.getByText("指派 4 人")).toBeVisible({ timeout: 30_000 });
  await teacher.getByRole("button", { name: "催交" }).first().click();
  const toast = await teacher.locator("[data-sonner-toast]").first().innerText({ timeout: 10_000 });
  reconcile("1-2 催交提醒到的还没交的人数", Number(/已提醒 (\d+) 名还没交的学生/.exec(toast)?.[1] ?? NaN), 2);
  await teacher.goto(`/teacher/instances/${quiz.id}/insights`);
  await expect(teacher).toHaveURL(new RegExp(`/teacher/instances/${quiz.id}\\?tab=analytics$`), { timeout: 30_000 });
  const avgCard = teacher.locator("#tabpanel-analytics").getByText("均分", { exact: true }).locator("..");
  await expect(avgCard).toContainText("满分", { timeout: 30_000 });
  const avgText = (await avgCard.innerText()).replace(/\s+/g, " ");
  reconcile("4-1 任务数据分析的均分和满分", [/均分 ([\d.]+)/.exec(avgText)?.[1], /满分 (\d+)/.exec(avgText)?.[1]], ["3.8", "9"]);

  // F3 one rule everywhere (lib/metrics/scores.ts): a task counts each student's latest grade, so the student who
  // got 50 last week and 80 now counts as 80 — the essay averages 80 on the task page and in the course tab alike.
  await teacher.goto(`/teacher/instances/${essay.id}?tab=analytics`);
  const essayAvg = teacher.locator("#tabpanel-analytics").getByText("均分", { exact: true }).locator("..");
  await expect(essayAvg).toContainText("满分", { timeout: 30_000 });
  const essayText = (await essayAvg.innerText()).replace(/\s+/g, " ");
  reconcile("F3 任务数据分析按每人最近一次", [/均分 ([\d.]+)/.exec(essayText)?.[1], /已批 (\d+) 人/.exec(essayText)?.[1]], ["80", "4"]);

  // Course analytics tab
  await teacher.goto(`/teacher/courses/${pilot.courseId}`);
  await teacher.getByRole("tab", { name: /数据分析/ }).click();
  const taskRow = (title: string) => teacher.getByRole("button").filter({ hasText: title }).filter({ hasText: "均分" }).first();
  await expect(taskRow("对账-无人提交")).toBeVisible({ timeout: 30_000 });
  reconcile("4-6 课程分析里没人交的任务均分", /均分\s*([\d.]+|—)/.exec(await taskRow("对账-无人提交").innerText())?.[1], "—");
  reconcile("4-6 课程分析「已提交」按人数", /(\d+\/\d+)\s*人?已提交/.exec(await taskRow("对账-半数提交").innerText())?.[1], "2/4");
  reconcile("F3 课程分析均分与任务页一致", /均分\s*([\d.]+\/\d+)/.exec(await taskRow("对账-全班80").innerText())?.[1], "80/100");
  expect(untouched.id).toBeTruthy();
});

// The list endpoints page (100 submissions, 100–200 members a page). One student handing in 101 times pushes the
// only other submitter off the first page, so a count built from page one alone is wrong (Codex review on #50).
test("counts still hold when a task has more than one page of submissions", async ({ pilot }) => {
  test.setTimeout(3 * 60_000);
  const { db, teacher } = pilot;
  const students = await db.user.findMany({ where: { classId: pilot.classId, role: "student" }, orderBy: { email: "asc" }, select: { id: true } });
  const busy = await publish(pilot, "对账-多次提交", { taskType: "subjective", subjectiveConfig: { prompt: "反复修改" },
    scoringCriteria: [{ name: "完整性", maxPoints: 100, order: 0 }] });
  const base = { taskId: busy.taskId, taskInstanceId: busy.id, taskType: "subjective" as const };
  await db.submission.create({ data: { ...base, studentId: students[3].id, status: "graded", score: 80, maxScore: 100,
    submittedAt: new Date(Date.now() - 2 * 86_400_000), gradedAt: new Date(Date.now() - 2 * 86_400_000) } });
  await db.submission.createMany({ data: Array.from({ length: 101 }, (_, i) => ({ ...base, studentId: students[0].id,
    status: "submitted" as const, submittedAt: new Date(Date.now() - i * 1000) })) });

  await teacher.goto(`/teacher/courses/${pilot.courseId}`);
  await teacher.getByRole("tab", { name: /数据分析/ }).click();
  const row = teacher.getByRole("button").filter({ hasText: "对账-多次提交" }).filter({ hasText: "均分" }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  reconcile("4-6 课程分析「已提交」翻页后按人数", /(\d+\/\d+)\s*人?已提交/.exec(await row.innerText())?.[1], "2/4");

  // Reminders are counted on the server from every submission; the task page reads every page too (Codex review on #52).
  await teacher.goto(`/teacher/instances/${busy.id}`);
  await expect(teacher.getByText("指派 4 人")).toBeVisible({ timeout: 30_000 });
  await teacher.getByRole("button", { name: "催交" }).first().click();
  const toast = await teacher.locator("[data-sonner-toast]").first().innerText({ timeout: 10_000 });
  reconcile("1-2 提交超过一页时催交按人数", Number(/已提醒 (\d+) 名还没交的学生/.exec(toast)?.[1] ?? NaN), 2);
  await teacher.goto(`/teacher/instances/${busy.id}?tab=analytics`);
  const analytics = teacher.locator("#tabpanel-analytics");
  await expect(analytics).toContainText(/已批 \d+|暂无批改/, { timeout: 30_000 });
  reconcile("4-1 任务分析翻页后按全部提交", /已批 (\d+)/.exec(await analytics.innerText())?.[1], "1");
});

// Audit 4-7, 4-9 (batch 2): what a student reads about their own grades. Twelve released attempts in one course,
// more than the 10 recent submissions the course page used to average, and a newer graded one not released yet.
test("student pages show their own average from every released grade, and unreleased grades as waiting", async ({ pilot }) => {
  test.setTimeout(3 * 60_000);
  const { db, student } = pilot;
  const essayTask = (prompt: string) => ({ taskType: "subjective", subjectiveConfig: { prompt },
    scoringCriteria: [{ name: "完整性", maxPoints: 100, order: 0 }] });
  const essay = await publish(pilot, "对账-学生多次", essayTask("反复练习"));
  const hidden = await publish(pilot, "对账-未公布", essayTask("等老师公布"));
  const now = Date.now();
  const minutesAgo = (m: number) => new Date(now - m * 60_000);
  const graded = { studentId: pilot.studentId, taskType: "subjective" as const, status: "graded" as const, maxScore: 70 };
  await db.submission.createMany({ data: Array.from({ length: 12 }, (_, i) => ({ ...graded, taskId: essay.taskId,
    taskInstanceId: essay.id, score: 20 + i * 4, submittedAt: minutesAgo(i + 2), gradedAt: minutesAgo(i + 2), releasedAt: minutesAgo(1) })) });
  await db.submission.create({ data: { ...graded, taskId: hidden.taskId, taskInstanceId: hidden.id, score: 7,
    submittedAt: minutesAgo(0), gradedAt: minutesAgo(0), releasedAt: null } });

  // Truth from the database: every released grade as a percent, averaged, rounded once at the end (lib/metrics/scores.ts).
  const average = (rows: { score: unknown; maxScore: unknown }[]) =>
    Math.round(rows.reduce((sum, r) => sum + (Number(r.score) / Number(r.maxScore)) * 100, 0) / rows.length);
  const released = { studentId: pilot.studentId, deletedAt: null, status: "graded" as const, releasedAt: { not: null } };
  const inCourse = await db.submission.findMany({ where: { ...released, taskInstance: { courseId: pilot.courseId } }, select: { score: true, maxScore: true } });
  expect(inCourse).toHaveLength(12);
  const everywhere = await db.submission.findMany({ where: { ...released, OR: [{ taskInstanceId: null },
    { taskInstance: { courseId: null } }, { taskInstance: { course: { deletedAt: null } } }] }, select: { score: true, maxScore: true } });

  await student.goto(`/courses/${pilot.courseId}`);
  const hero = student.getByText(/已完成 \d+ \/ \d+ 项任务/).first();
  await expect(hero).toContainText("均分", { timeout: 30_000 });
  reconcile("4-9 学生课程页均分", Number(/均分 (\d+)/.exec(await hero.innerText())?.[1]), average(inCourse));
  await student.getByRole("tab", { name: "成绩" }).click();
  const summary = student.getByText(/次提交 · 已公布/).first();
  await expect(summary).toBeVisible({ timeout: 15_000 });
  reconcile("4-9 课程「成绩」标签均分", Number(/平均 (\d+) 分/.exec(await summary.innerText())?.[1]), average(inCourse));
  await student.getByRole("tab", { name: /任务/ }).click();
  const hiddenRow = student.locator("div.rounded-xl").filter({ hasText: "对账-未公布" }).first();
  await expect(hiddenRow).toBeVisible({ timeout: 15_000 });
  reconcile("4-7 未公布的成绩不显示「已批改」", /已批改|结果/.test(await hiddenRow.innerText()), false);

  await student.goto("/grades");
  const header = student.getByText(/次提交 · 已公布/).first();
  await expect(header).toBeVisible({ timeout: 30_000 });
  reconcile("4-9 「我的成绩」均分", Number(/平均 (\d+)%/.exec(await header.innerText())?.[1]), average(everywhere));
  await student.goto("/dashboard");
  await expect(student.getByText("平均得分", { exact: true })).toBeVisible({ timeout: 30_000 });
  reconcile("4-9 学生仪表盘「平均得分」", await kpi(student, "平均得分"), average(everywhere));
});

type Published = { id: string; taskId: string };
async function publish(pilot: Pilot, title: string, task: Record<string, unknown>): Promise<Published> {
  const created = await api(pilot.teacher.request, "post", "/api/lms/task-instances/with-task", {
    task: { taskName: `${pilot.prefix}-${title}`, ...task },
    instance: { title, courseId: pilot.courseId, classId: pilot.classId, chapterId: pilot.chapterId, sectionId: pilot.sectionId,
      dueAt: new Date(Date.now() + 86400_000).toISOString() },
  });
  return created.instance ?? created.taskInstance ?? created;
}

async function kpi(page: Page, label: string) {
  const card = page.locator('[data-slot="card"]').filter({ has: page.getByText(label, { exact: true }) }).first();
  return Number(await card.locator(".fs-num").first().innerText());
}

async function deltaShown(page: Page) {
  const text = await page.getByText(/较上周/).first().innerText({ timeout: 5_000 }).catch(() => "");
  const match = /([+-]?[\d.]+)\s*较上周/.exec(text);
  return match ? Number(match[1]) : null;
}

// Same week boundary as the dashboard (Monday 00:00 in the browser's time zone, which is this machine's).
function startOfWeek(now: Date) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

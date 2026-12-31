import { randomUUID } from "node:crypto";
import type { Locator, Page, Request } from "@playwright/test";
import { test, expect, createPublished, expectUncovered, login, mockControl, type Pilot } from "./fixtures";

// TEACH-B: the teacher's task page groups hand-ins by what is left to do (未出分 / 需复核 / 可公布 / 已公布).
// Releasing a group sends exactly the releasable submission ids in view: never ones held for review, never ones
// already released, never ones a search hides, and every one across all pages of the list.

const NAMES = ["进度甲", "进度乙", "进度丙", "进度丁", "进度戊", "进度己", "进度庚", "进度辛", "进度壬"];

function captureReleases(page: Page) {
  const bodies: Array<{ submissionIds: string[]; released: boolean }> = [];
  const listener = (req: Request) => {
    if (req.method() === "POST" && req.url().includes("/api/submissions/batch-release")) bodies.push(req.postDataJSON());
  };
  page.on("request", listener);
  return { bodies, stop: () => page.off("request", listener) };
}

async function essay(pilot: Pilot) {
  return createPublished(pilot, {
    taskType: "subjective", subjectiveConfig: { prompt: "写一份家庭预算" }, scoringCriteria: [{ name: "完整性", maxPoints: 70, order: 0 }],
  });
}

test("eight hand-ins split 3 / 1 / 2 / 2, one student is missing, and 公布本组 sends exactly the releasable ids", async ({ pilot }) => {
  test.setTimeout(4 * 60_000);
  const { db, teacher } = pilot;
  const owner = await db.user.findUniqueOrThrow({ where: { email: "teacher1@finsim.edu.cn" } });
  const tag = `${pilot.prefix}-progress`;
  // A class of exactly nine made-up students, so "one has not handed in" does not depend on other tests' rosters.
  const cls = await db.class.create({ data: { name: tag, createdBy: owner.id } });
  const instance = await essay(pilot);
  try {
    await db.user.createMany({ data: NAMES.map((name, i) => ({ id: randomUUID(), email: `${tag}-${i}@example.test`, name, passwordHash: owner.passwordHash, role: "student" as const, classId: cls.id })) });
    const students = await db.user.findMany({ where: { classId: cls.id }, select: { id: true, name: true } });
    const by = (name: string) => students.find((s) => s.name === name)!.id;
    await db.taskInstance.update({ where: { id: instance.id }, data: { classId: cls.id } });

    const base = { taskId: instance.taskId, taskInstanceId: instance.id, taskType: "subjective" as const, maxScore: 70 };
    const t = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);
    const releasedAt = new Date(Date.now() - 30 * 60_000);
    const make = (name: string, data: Record<string, unknown>) => db.submission.create({ data: { ...base, studentId: by(name), submittedAt: t(60), ...data } });
    const queued = await make("进度甲", { status: "submitted" });
    const grading = await make("进度乙", { status: "grading" });
    const failed = await make("进度丙", { status: "failed" });
    const review = await make("进度丁", { status: "graded", score: null, gradedAt: t(40), reviewReason: "对话记录和系统记录对不上" });
    const ready1 = await make("进度戊", { status: "graded", score: 56, gradedAt: t(40) });
    const ready2 = await make("进度己", { status: "graded", score: 60, gradedAt: t(40) });
    const done1 = await make("进度庚", { status: "graded", score: 50, gradedAt: t(40), releasedAt });
    const done2 = await make("进度辛", { status: "graded", score: 66, gradedAt: t(40), releasedAt });

    await teacher.setViewportSize({ width: 1440, height: 900 });
    await teacher.goto(`/teacher/instances/${instance.id}`);
    const summary = teacher.getByTestId("progress-summary");
    for (const [key, n] of [["unscored", 3], ["review", 1], ["releasable", 2], ["released", 2]] as const) {
      await expect(summary.getByTestId(`progress-count-${key}`)).toHaveText(String(n), { timeout: 30_000 });
    }
    await expect(summary.getByTestId("progress-open-text")).toContainText("还有 6 份没处理完");
    await expect(summary.getByRole("heading", { level: 2 })).toHaveText("已交 8 份，4 份暂不能公布");
    await expect(summary.getByTestId("progress-unscored")).toContainText("待批改 1 · 批改中 1 · 批改失败 1");
    await expect(summary.getByTestId("progress-review")).toContainText("需复核 1 份 · 进度丁");
    await expect(summary.getByTestId("progress-review")).toContainText("对话记录和系统记录对不上");
    await expect(summary.getByTestId("progress-missing")).toContainText("还有 1 人未交");
    await expect(summary.getByTestId("progress-missing")).toContainText("进度壬");
    // low-frequency release settings start folded
    await expect(teacher.locator("#release-settings-panel")).toHaveCount(0);
    await summary.getByRole("button", { name: /公布设置/ }).click();
    await expect(teacher.locator("#release-settings-panel")).toBeVisible();
    await summary.getByRole("button", { name: /公布设置/ }).click();

    // Each column holds the real submissions of its group.
    await summary.getByRole("button", { name: /可公布/ }).click();
    const col = (key: string) => teacher.getByTestId(`progress-group-${key}`);
    const idsIn = async (key: string) => (await col(key).locator("[data-submission-id]").evaluateAll((els) => els.map((e) => e.getAttribute("data-submission-id")))).sort();
    await expect(col("releasable").locator("[data-submission-id]")).toHaveCount(2, { timeout: 15_000 });
    expect(await idsIn("unscored")).toEqual([queued.id, grading.id, failed.id].sort());
    expect(await idsIn("review")).toEqual([review.id]);
    expect(await idsIn("releasable")).toEqual([ready1.id, ready2.id].sort());
    expect(await idsIn("released")).toEqual([done1.id, done2.id].sort());
    // Only 可公布 can release a whole group; work held for review cannot be released from its card; work the AI is
    // grading offers no second grading.
    await expect(teacher.getByRole("button", { name: /公布本组/ })).toHaveCount(1);
    await expect(col("releasable").getByRole("button", { name: "公布本组 2 份" })).toBeVisible();
    await expect(col("review").getByRole("button", { name: "公布", exact: true })).toHaveCount(0);
    await expect(col("review").getByRole("button", { name: "核对对话并评分" })).toBeVisible();
    await expect(teacher.getByTestId("progress-group-review-footer")).toContainText("评分前不会进入可公布");
    await expect(col("unscored").locator(`[data-submission-id="${grading.id}"]`).getByRole("button")).toHaveCount(0);
    await expect(col("unscored").getByRole("button", { name: "开始批改（2 份）" })).toBeVisible();
    // 列底公布区：只发给本组的名单 + 公布本组；已公布列说明学生能看到
    await expect(col("releasable").getByTestId("release-scope")).toHaveText(/只发给本组：进度(己、进度戊|戊、进度己)/);
    await expect(teacher.getByTestId("progress-group-released-footer")).toContainText("学生已能看到分数与 AI 评语");

    // Count and names before releasing; cancelling sends nothing.
    const releases = captureReleases(teacher);
    await col("releasable").getByRole("button", { name: "公布本组 2 份" }).click();
    const dialog = teacher.getByRole("alertdialog");
    await expect(dialog).toContainText("公布本组 2 份成绩？");
    await expect(dialog).toContainText("共 2 名学生");
    await expect(dialog.getByTestId("release-roster").locator("li")).toHaveText(["进度己", "进度戊"].sort((a, b) => a.localeCompare(b, "zh-CN")));
    await dialog.getByRole("button", { name: "取消" }).click();
    expect(releases.bodies).toEqual([]);

    // A search narrows the group: only the one shown goes out.
    await teacher.getByPlaceholder("搜索学生姓名").fill("进度己");
    await col("releasable").getByRole("button", { name: "公布本组 1 份" }).click();
    await expect(dialog).toContainText("搜索筛选出的 1 份");
    await expect(dialog.getByTestId("release-roster").locator("li")).toHaveText(["进度己"]);
    await dialog.getByRole("button", { name: "确认公布 1 份" }).click();
    await expect(teacher.locator("[data-sonner-toast]").filter({ hasText: "已公布 1 份" }).first()).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => releases.bodies.length).toBe(1);
    expect(releases.bodies[0]).toEqual({ submissionIds: [ready2.id], released: true });

    // Clear the search: the rest of the group, and nothing else.
    await teacher.getByPlaceholder("搜索学生姓名").fill("");
    await expect(col("released").locator("[data-submission-id]")).toHaveCount(3, { timeout: 15_000 });
    await col("releasable").getByRole("button", { name: "公布本组 1 份" }).click();
    await expect(dialog.getByTestId("release-roster").locator("li")).toHaveText(["进度戊"]);
    await dialog.getByRole("button", { name: "确认公布 1 份" }).click();
    await expect.poll(() => releases.bodies.length, { timeout: 15_000 }).toBe(2);
    expect(releases.bodies[1]).toEqual({ submissionIds: [ready1.id], released: true });
    releases.stop();
    await expect(col("releasable").locator("[data-submission-id]")).toHaveCount(0, { timeout: 15_000 });

    const after = new Map((await db.submission.findMany({ where: { taskInstanceId: instance.id }, select: { id: true, status: true, releasedAt: true } })).map((s) => [s.id, s]));
    expect(after.get(ready1.id)!.releasedAt).not.toBeNull();
    expect(after.get(ready2.id)!.releasedAt).not.toBeNull();
    expect(after.get(review.id)!.releasedAt).toBeNull();
    for (const s of [queued, grading, failed]) expect(after.get(s.id)).toMatchObject({ status: s.status, releasedAt: null });
    // already-released work was not sent again (its release time did not move)
    expect(after.get(done1.id)!.releasedAt?.getTime()).toBe(releasedAt.getTime());
    expect(after.get(done2.id)!.releasedAt?.getTime()).toBe(releasedAt.getTime());

    // The separate reminder goes to the one student who has not handed in.
    await summary.getByRole("button", { name: "提醒未交的 1 人" }).click();
    await expect(teacher.locator("[data-sonner-toast]").filter({ hasText: "已提醒 1 名还没交的学生" }).first()).toBeVisible({ timeout: 15_000 });
    const reminded = await db.notification.findMany({ where: { userId: { in: students.map((s) => s.id) }, type: "remind" }, select: { userId: true } });
    expect(reminded.map((n) => n.userId)).toEqual([by("进度壬")]);

    // On a phone every group stays reachable.
    await teacher.setViewportSize({ width: 390, height: 844 });
    await teacher.goto(`/teacher/instances/${instance.id}?tab=submissions`);
    const tabs = teacher.getByRole("tablist", { name: "处理进度分组" });
    await expect(tabs).toBeVisible({ timeout: 30_000 });
    for (const [label, key, n] of [["未出分", "unscored", 3], ["需复核", "review", 1], ["可公布", "releasable", 0], ["已公布", "released", 4]] as const) {
      await tabs.getByRole("tab", { name: new RegExp(label) }).click();
      await expect(col(key)).toBeVisible();
      await expect(col(key).locator("[data-submission-id]")).toHaveCount(n);
    }
  } finally {
    await db.submission.deleteMany({ where: { taskInstanceId: instance.id } });
    await db.taskInstance.update({ where: { id: instance.id }, data: { classId: pilot.classId } });
    await db.user.deleteMany({ where: { email: { startsWith: tag } } });
    await db.class.delete({ where: { id: cls.id } });
  }
});

test("公布本组 covers releasable work on every page of the list and nothing held for review or already released", async ({ pilot }) => {
  test.setTimeout(4 * 60_000);
  const { db, teacher } = pilot;
  const instance = await essay(pilot);
  const students = await db.user.findMany({ where: { classId: pilot.classId, role: "student" }, orderBy: { email: "asc" }, select: { id: true, name: true } });
  const base = { taskId: instance.taskId, taskInstanceId: instance.id, taskType: "subjective" as const, maxScore: 70, gradedAt: new Date() };
  // 103 releasable attempts spread over the class: more than one page (100) of the submissions list
  await db.submission.createMany({ data: Array.from({ length: 103 }, (_, i) => ({ ...base, studentId: students[i % students.length].id, status: "graded" as const, score: 40 + (i % 30), submittedAt: new Date(Date.now() - i * 60_000) })) });
  const held = await db.submission.create({ data: { ...base, studentId: students[0].id, status: "graded", score: null, reviewReason: "引用核对不上", submittedAt: new Date(Date.now() - 200 * 60_000) } });
  const releasedAt = new Date(Date.now() - 300 * 60_000);
  const done = await db.submission.create({ data: { ...base, studentId: students[1].id, status: "graded", score: 60, releasedAt, submittedAt: new Date(Date.now() - 300 * 60_000) } });
  const expected = (await db.submission.findMany({ where: { taskInstanceId: instance.id, status: "graded", reviewReason: null, releasedAt: null }, select: { id: true } })).map((s) => s.id).sort();
  expect(expected).toHaveLength(103);

  await teacher.setViewportSize({ width: 1440, height: 900 });
  await teacher.goto(`/teacher/instances/${instance.id}?tab=submissions`);
  const col = (key: string) => teacher.getByTestId(`progress-group-${key}`);
  await expect(col("releasable").getByRole("button", { name: "公布本组 103 份" })).toBeVisible({ timeout: 30_000 });
  const releases = captureReleases(teacher);
  await col("releasable").getByRole("button", { name: "公布本组 103 份" }).click();
  const dialog = teacher.getByRole("alertdialog");
  await expect(dialog).toContainText(`共 ${students.length} 名学生`);
  await expect(dialog.getByTestId("release-roster").locator("li")).toHaveCount(students.length);
  await dialog.getByRole("button", { name: "确认公布 103 份" }).click();
  await expect(teacher.locator("[data-sonner-toast]").filter({ hasText: "已公布 103 份" }).first()).toBeVisible({ timeout: 15_000 });
  releases.stop();
  expect(releases.bodies).toHaveLength(1);
  expect([...releases.bodies[0].submissionIds].sort()).toEqual(expected);
  expect(releases.bodies[0].submissionIds).not.toContain(held.id);
  expect(releases.bodies[0].submissionIds).not.toContain(done.id);

  const heldAfter = await db.submission.findUniqueOrThrow({ where: { id: held.id } });
  expect(heldAfter.releasedAt).toBeNull();
  const doneAfter = await db.submission.findUniqueOrThrow({ where: { id: done.id } });
  expect(doneAfter.releasedAt?.getTime()).toBe(releasedAt.getTime());
  expect(await db.submission.count({ where: { taskInstanceId: instance.id, releasedAt: { not: null } } })).toBe(104);
});

test("「全部列表」刚过 50 份（开始只画看得见的几行）时，第一行看得见，往下滚看得到最后一行，窄一点的电脑上表头和行对得齐", async ({ pilot }) => {
  const { db, teacher } = pilot;
  const instance = await essay(pilot);
  const students = await db.user.findMany({ where: { classId: pilot.classId, role: "student" }, select: { id: true } });
  // Newest first: scores run 10 … 60 from the top row to the bottom one.
  await db.submission.createMany({ data: Array.from({ length: 51 }, (_, i) => ({ taskId: instance.taskId, taskInstanceId: instance.id, taskType: "subjective" as const, maxScore: 70, studentId: students[i % students.length].id, status: "graded" as const, score: 10 + i, gradedAt: new Date(), submittedAt: new Date(Date.now() - i * 60_000) })) });

  await teacher.setViewportSize({ width: 1440, height: 900 });
  await teacher.goto(`/teacher/instances/${instance.id}?tab=submissions`);
  await teacher.getByRole("button", { name: "全部列表" }).click({ timeout: 30_000 });
  await expect(teacher.getByText("显示 51 条 · 共 51 份")).toBeVisible();
  const first = teacher.getByText("10/70", { exact: true });
  await expectUncovered("第一行", first);
  await first.hover();
  await teacher.mouse.wheel(0, 10_000);
  const last = teacher.getByText("60/70", { exact: true });
  await last.scrollIntoViewIfNeeded();
  await expectUncovered("最后一行", last);

  // Too narrow for all columns: header and rows scroll sideways together, so a score stays under its own heading.
  await teacher.setViewportSize({ width: 1280, height: 720 });
  const publish = teacher.getByRole("button", { name: "公布", exact: true }).last();
  await publish.scrollIntoViewIfNeeded();
  await expect(publish).toBeInViewport({ ratio: 1 });
  const right = (locator: Locator) => locator.evaluate((el) => el.getBoundingClientRect().right);
  expect(Math.abs((await right(teacher.getByText("教师分", { exact: true }))) - (await right(last))), "「教师分」表头和这一列的分差几像素").toBeLessThan(20);
});

async function graded(pilot: Pilot, instance: { id: string; taskId: string }, studentId: string, data: Record<string, unknown> = {}) {
  return pilot.db.submission.create({
    data: { taskId: instance.taskId, taskInstanceId: instance.id, taskType: "subjective", maxScore: 70, studentId, status: "graded", score: 55, gradedAt: new Date(), submittedAt: new Date(), ...data },
  });
}

test("a release dialog opened on an old roster does not re-release work withdrawn meanwhile; the list's 批量公布 confirms the same roster and leaves withdrawn and released work alone", async ({ pilot }) => {
  test.setTimeout(4 * 60_000);
  const { db, teacher } = pilot;
  const instance = await essay(pilot);
  const students = await db.user.findMany({ where: { classId: pilot.classId, role: "student" }, orderBy: { email: "asc" }, select: { id: true, name: true }, take: 4 });
  expect(students.length).toBe(4);
  const [s0, s1, s2, s3] = students;
  const notices = (userId: string) => db.notification.count({ where: { userId, type: "grade_released" } });
  const a = await graded(pilot, instance, s0.id);
  const b = await graded(pilot, instance, s1.id);
  const before = { s0: await notices(s0.id), s1: await notices(s1.id) };

  await teacher.setViewportSize({ width: 1440, height: 900 });
  await teacher.goto(`/teacher/instances/${instance.id}?tab=submissions`);
  const col = (key: string) => teacher.getByTestId(`progress-group-${key}`);
  await col("releasable").getByRole("button", { name: "公布本组 2 份" }).click({ timeout: 30_000 });
  const dialog = teacher.getByRole("alertdialog");
  await expect(dialog.getByTestId("release-roster").locator("li")).toHaveCount(2);

  // Another tab releases b and then withdraws it while this dialog is still open.
  for (const released of [true, false]) {
    const res = await teacher.request.post(`/api/submissions/${b.id}/release`, { data: { released } });
    expect(res.ok()).toBe(true);
  }
  expect(await notices(s1.id)).toBe(before.s1 + 1);

  const releases = captureReleases(teacher);
  await dialog.getByRole("button", { name: "确认公布 2 份" }).click();
  const toast = teacher.locator("[data-sonner-toast]").filter({ hasText: "已公布 1 份" }).first();
  await expect(toast).toBeVisible({ timeout: 15_000 });
  await expect(toast).toContainText("1 份在你确认前状态变了");
  releases.stop();
  expect([...releases.bodies[0].submissionIds].sort()).toEqual([a.id, b.id].sort());
  const bAfter = await db.submission.findUniqueOrThrow({ where: { id: b.id } });
  expect(bAfter.releasedAt).toBeNull();
  expect(bAfter.releaseSuppressedAt).not.toBeNull();
  const aReleasedAt = (await db.submission.findUniqueOrThrow({ where: { id: a.id } })).releasedAt;
  expect(aReleasedAt).not.toBeNull();
  // One notice for a (released now); none extra for b (withdrawn before the stale confirm).
  expect(await notices(s0.id)).toBe(before.s0 + 1);
  expect(await notices(s1.id)).toBe(before.s1 + 1);

  // The full list: tick everything; 批量公布 only offers the one that can go out, behind the same roster check.
  const c = await graded(pilot, instance, s2.id);
  const held = await graded(pilot, instance, s3.id, { score: null, reviewReason: "引用核对不上" });
  await teacher.reload();
  await teacher.getByRole("button", { name: "全部列表" }).click();
  for (const st of [s0, s1, s2, s3]) await teacher.getByRole("checkbox", { name: `选择 ${st.name}` }).click({ timeout: 30_000 });
  const listReleases = captureReleases(teacher);
  await teacher.getByRole("button", { name: /批量公布/ }).click();
  await expect(dialog).toContainText("公布选中的 1 份成绩？");
  await expect(dialog.getByTestId("release-roster").locator("li")).toHaveText([s2.name]);
  await dialog.getByRole("button", { name: "确认公布 1 份" }).click();
  await expect(teacher.locator("[data-sonner-toast]").filter({ hasText: "已公布 1 份" }).first()).toBeVisible({ timeout: 15_000 });
  listReleases.stop();
  expect(listReleases.bodies).toEqual([{ submissionIds: [c.id], released: true }]);
  const rows = new Map((await db.submission.findMany({ where: { taskInstanceId: instance.id } })).map((r) => [r.id, r]));
  expect(rows.get(b.id)!.releasedAt).toBeNull();
  expect(rows.get(held.id)!.releasedAt).toBeNull();
  expect(rows.get(c.id)!.releasedAt).not.toBeNull();
  // already released: not sent again, its release time did not move
  expect(rows.get(a.id)!.releasedAt?.getTime()).toBe(aReleasedAt!.getTime());
  expect(await notices(s1.id)).toBe(before.s1 + 1);

  // The teacher can still deliberately re-release the withdrawn one on its own.
  await teacher.getByRole("button", { name: "按进度分组" }).click();
  await col("releasable").locator(`[data-submission-id="${b.id}"]`).getByRole("button", { name: "公布", exact: true }).click();
  await expect.poll(async () => (await db.submission.findUniqueOrThrow({ where: { id: b.id } })).releasedAt).not.toBeNull();
});

test("the roster and the success message count students by account: same-name students apart, one student's two hand-ins once; during the dialog, work the teacher re-graded goes out with its latest score, while work back in grading or now held for review stays back", async ({ pilot }) => {
  test.setTimeout(4 * 60_000);
  const { db, teacher } = pilot;
  const owner = await db.user.findUniqueOrThrow({ where: { email: "teacher1@finsim.edu.cn" } });
  const tag = `${pilot.prefix}-names`;
  const cls = await db.class.create({ data: { name: tag, createdBy: owner.id } });
  const instance = await essay(pilot);
  try {
    await db.taskInstance.update({ where: { id: instance.id }, data: { classId: cls.id } });
    const names = ["王同名", "王同名", "李两份", "赵复评", "钱重批", "孙转复核"];
    await db.user.createMany({
      data: names.map((name, i) => ({ id: randomUUID(), email: `${tag}-${i}@example.test`, name, passwordHash: owner.passwordHash, role: "student" as const, classId: cls.id })),
    });
    const [w1, w2, li, zhao, qian, sun] = await db.user.findMany({ where: { classId: cls.id }, orderBy: { email: "asc" }, select: { id: true, name: true } });
    const a = await graded(pilot, instance, w1.id);
    const b = await graded(pilot, instance, w2.id);
    const l1 = await graded(pilot, instance, li.id);
    const l2 = await graded(pilot, instance, li.id);
    const re = await graded(pilot, instance, zhao.id, { score: 40, subjectiveSubmission: { create: { textAnswer: "复评的那份", evaluation: { feedback: "原来的评语" } } } });
    const back = await graded(pilot, instance, qian.id);
    const toReview = await graded(pilot, instance, sun.id);
    const notices = (userId: string) => db.notification.count({ where: { userId, type: "grade_released" } });
    const ids = [w1, w2, li, zhao, qian, sun].map((u) => u.id);
    const before = await Promise.all(ids.map(notices));

    await teacher.setViewportSize({ width: 1440, height: 900 });
    await teacher.goto(`/teacher/instances/${instance.id}?tab=submissions`);
    await teacher.getByTestId("progress-group-releasable").getByRole("button", { name: "公布本组 7 份" }).click({ timeout: 30_000 });
    const dialog = teacher.getByRole("alertdialog");
    await expect(dialog).toContainText("共 6 名学生");
    await expect(dialog.getByTestId("release-roster").locator("li")).toHaveCount(6);
    await expect(dialog).toContainText("重新进入批改或转为需复核的不会发出");
    await expect(dialog).toContainText("老师复评后仍可公布的，按复评后的最新成绩发出");

    // Meanwhile, in other tabs: the teacher re-grades one (still releasable), one goes back to the AI, one is held for review.
    const regrade = await teacher.request.post(`/api/submissions/${re.id}/grade`, { data: { score: 60, maxScore: 70, feedback: "复评后的评语", expectedStatus: "graded" } });
    expect(regrade.status()).toBe(200);
    await db.submission.update({ where: { id: back.id }, data: { status: "grading" } });
    await db.submission.update({ where: { id: toReview.id }, data: { score: null, reviewReason: "引用核对不上" } });

    await dialog.getByRole("button", { name: "确认公布 7 份" }).click();
    const toast = teacher.locator("[data-sonner-toast]").filter({ hasText: "已公布 5 份" }).first();
    await expect(toast).toBeVisible({ timeout: 15_000 });
    // 4 students by account: the two 王同名 are two people, 李两份's two hand-ins are one person.
    await expect(toast).toContainText("公布给 4 名学生");
    await expect(toast).toContainText("2 份在你确认前状态变了");

    const rows = new Map((await db.submission.findMany({ where: { taskInstanceId: instance.id } })).map((r) => [r.id, r]));
    for (const id of [a.id, b.id, l1.id, l2.id, re.id]) expect(rows.get(id)!.releasedAt).not.toBeNull();
    expect(Number(rows.get(re.id)!.score)).toBe(60);
    expect(rows.get(back.id)!.releasedAt).toBeNull();
    expect(rows.get(toReview.id)!.releasedAt).toBeNull();
    // Notices follow the existing rule (one per released hand-in) and only for what actually went out.
    const after = await Promise.all(ids.map(notices));
    expect(after.map((n, i) => n - before[i])).toEqual([1, 1, 2, 1, 0, 0]);
    // The student sees the re-graded score and comment.
    const seen = await db.submission.findUniqueOrThrow({ where: { id: re.id }, include: { subjectiveSubmission: true } });
    expect((seen.subjectiveSubmission?.evaluation as { feedback?: string } | null)?.feedback).toBe("复评后的评语");
  } finally {
    await db.notification.deleteMany({ where: { user: { email: { startsWith: tag } } } });
    await db.submission.deleteMany({ where: { taskInstanceId: instance.id } });
    await db.taskInstance.update({ where: { id: instance.id }, data: { classId: pilot.classId } });
    await db.user.deleteMany({ where: { email: { startsWith: tag } } });
    await db.class.delete({ where: { id: cls.id } });
  }
});

test("with a real grading job in flight, a stale grading-page save is refused while a teacher's explicit takeover still completes and the late AI result does not overwrite it", async ({ pilot, browser }) => {
  test.setTimeout(3 * 60_000);
  const { db, teacher, student } = pilot;
  const instance = await essay(pilot);
  // Slow the AI down so the grading job is genuinely running when the teacher acts (the staging smoke-03 timing).
  await mockControl({ delayMs: 10_000 });
  const submitted = await student.request.post("/api/submissions", {
    data: { requestId: randomUUID(), taskType: "subjective", taskId: instance.taskId, taskInstanceId: instance.id, textAnswer: "预算先留三个月应急金，再按比例分配消费和储蓄。", attachments: [] },
  });
  expect([200, 201]).toContain(submitted.status());
  const id: string = (await submitted.json()).data.id;
  await expect.poll(async () => (await db.submission.findUniqueOrThrow({ where: { id } })).status, { timeout: 30_000 }).toBe("grading");

  // A grading-page save made on the state it saw before the AI picked the work up is refused and writes nothing.
  const stale = await teacher.request.post(`/api/submissions/${id}/grade`, { data: { score: 50, maxScore: 70, expectedStatus: "submitted" } });
  expect(stale.status()).toBe(409);
  expect((await stale.json()).error.code).toBe("SUBMISSION_GRADING_IN_PROGRESS");
  expect(await db.submission.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "grading", score: null });

  // The teacher's explicit takeover (no page state sent, as smoke-03 does) completes as it did before.
  const takeover = await teacher.request.post(`/api/submissions/${id}/grade`, { data: { score: 55, maxScore: 70, feedback: "老师接管评分" } });
  expect(takeover.status()).toBe(200);
  const byTeacher = await db.submission.findUniqueOrThrow({ where: { id }, include: { subjectiveSubmission: true } });
  expect(byTeacher.status).toBe("graded");
  expect(Number(byTeacher.score)).toBe(55);

  // The AI answer arrives later and its write is refused (existing rule): the job goes back to the queue, and when the
  // retry runs it finds the work already graded and stops without writing. The teacher's grade is untouched throughout.
  const job = () => db.asyncJob.findFirstOrThrow({ where: { entityId: id, type: "submission_grade" } });
  const unchanged = async () => {
    const now = await db.submission.findUniqueOrThrow({ where: { id }, include: { subjectiveSubmission: true } });
    expect(now.status).toBe("graded");
    expect(Number(now.score)).toBe(55);
    expect(now.gradedAt?.getTime()).toBe(byTeacher.gradedAt?.getTime());
    expect((now.subjectiveSubmission?.evaluation as { feedback?: string } | null)?.feedback).toBe("老师接管评分");
  };
  await expect.poll(async () => (await job()).status, { timeout: 60_000 }).toBe("queued");
  await unchanged();
  await mockControl({ reset: true });
  // Stand in for the two-minute cron, as core-flows does.
  await db.asyncJob.updateMany({ where: { entityId: id, type: "submission_grade", status: "queued" }, data: { createdAt: new Date(Date.now() - 120_000) } });
  const admin = await login(browser, "admin@finsim.edu.cn");
  try {
    const swept = await admin.request.post("/api/cron/sweep-stuck-jobs", { timeout: 100_000 });
    expect(swept.ok(), await swept.text()).toBeTruthy();
  } finally {
    await admin.context().close();
  }
  await expect.poll(async () => (await job()).status, { timeout: 45_000 }).toBe("succeeded");
  await unchanged();

  // Released, the student sees the teacher's score.
  expect((await teacher.request.post(`/api/submissions/${id}/release`, { data: { released: true } })).status()).toBe(200);
  const seen = await (await student.request.get(`/api/submissions/${id}`)).json();
  expect(Number(seen.data.score)).toBe(55);
});

test("skipping from a single grading never lands on work the AI is grading; saving re-checks the state and the server refuses a manual grade while grading runs", async ({ pilot }) => {
  test.setTimeout(4 * 60_000);
  const { db, teacher } = pilot;
  const instance = await essay(pilot);
  const students = await db.user.findMany({ where: { classId: pilot.classId, role: "student" }, orderBy: { email: "asc" }, select: { id: true, name: true }, take: 4 });
  const [s0, s1, s2, s3] = students;
  const base = { taskId: instance.taskId, taskInstanceId: instance.id, taskType: "subjective" as const, maxScore: 70 };
  const t = (m: number) => new Date(Date.now() - m * 60_000);
  const first = await db.submission.create({ data: { ...base, studentId: s0.id, status: "submitted", submittedAt: t(1) } });
  const running = await db.submission.create({ data: { ...base, studentId: s1.id, status: "grading", submittedAt: t(2) } });
  const third = await db.submission.create({ data: { ...base, studentId: s2.id, status: "submitted", submittedAt: t(3) } });
  const done = await db.submission.create({ data: { ...base, studentId: s3.id, status: "graded", score: 50, gradedAt: t(4), submittedAt: t(4) } });

  await teacher.setViewportSize({ width: 1440, height: 900 });
  await teacher.goto(`/teacher/instances/${instance.id}?tab=submissions`);
  const col = (key: string) => teacher.getByTestId(`progress-group-${key}`);
  await col("unscored").locator(`[data-submission-id="${first.id}"]`).getByRole("button", { name: "批改", exact: true }).click({ timeout: 30_000 });
  const drawer = teacher.getByRole("dialog");
  await expect(drawer).toContainText(s0.name);
  await drawer.getByRole("button", { name: "跳过" }).click();
  // Skips the one the AI is grading and opens the next one that can be graded by hand.
  await expect(drawer).toContainText(s2.name);
  await expect(drawer).not.toContainText(s1.name);

  // While the drawer is open the AI picks this one up: saving re-checks and writes nothing.
  await db.submission.update({ where: { id: third.id }, data: { status: "grading" } });
  await drawer.locator('input[type="number"]').first().fill("60");
  await drawer.getByRole("button", { name: "保存", exact: true }).click();
  await expect(drawer.getByTestId("grading-in-progress")).toBeVisible({ timeout: 15_000 });
  await expect(drawer.getByRole("button", { name: "保存", exact: true })).toBeDisabled();
  const thirdAfter = await db.submission.findUniqueOrThrow({ where: { id: third.id } });
  expect(thirdAfter).toMatchObject({ status: "grading", score: null });

  // The check happens on the server under the row lock, against the state the grading page saw.
  const res = await teacher.request.post(`/api/submissions/${running.id}/grade`, { data: { score: 60, maxScore: 70, expectedStatus: "submitted" } });
  expect(res.status()).toBe(409);
  expect((await res.json()).error.code).toBe("SUBMISSION_GRADING_IN_PROGRESS");
  expect(await db.submission.findUniqueOrThrow({ where: { id: running.id } })).toMatchObject({ status: "grading", score: null });
  // Work that finished grading after the page loaded is not overwritten from the old form either.
  await db.submission.update({ where: { id: first.id }, data: { status: "graded", score: 40, gradedAt: new Date() } });
  const stale = await teacher.request.post(`/api/submissions/${first.id}/grade`, { data: { score: 60, maxScore: 70, expectedStatus: "submitted" } });
  expect(stale.status()).toBe(409);
  expect((await stale.json()).error.code).toBe("SUBMISSION_STATUS_CHANGED");
  expect(Number((await db.submission.findUniqueOrThrow({ where: { id: first.id } })).score)).toBe(40);
  // Callers that send no state keep the existing rule (the staging smoke grades by hand right after submitting):
  // the teacher's grade is saved even while grading runs, and a late AI result is then dropped.
  const legacy = await teacher.request.post(`/api/submissions/${running.id}/grade`, { data: { score: 61, maxScore: 70 } });
  expect(legacy.status()).toBe(200);
  expect(await db.submission.findUniqueOrThrow({ where: { id: running.id } })).toMatchObject({ status: "graded" });

  // Narrow screen, on a graded one (the most buttons): the drawer's buttons wrap instead of being cut off.
  await drawer.press("Escape");
  await teacher.setViewportSize({ width: 390, height: 844 });
  await teacher.reload();
  await teacher.getByRole("tablist", { name: "处理进度分组" }).getByRole("tab", { name: /可公布/ }).click({ timeout: 30_000 });
  await col("releasable").locator(`[data-submission-id="${done.id}"]`).getByRole("button", { name: "复评" }).click();
  await expect(drawer).toContainText(s3.name);
  await expect.poll(async () => Math.round((await drawer.boundingBox())?.x ?? -1)).toBe(0);
  for (const name of ["撤销批改", "跳过", "保存", "保存 & 下一份"]) {
    const box = (await drawer.getByRole("button", { name, exact: true }).boundingBox())!;
    expect(box.x, name).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, name).toBeLessThanOrEqual(390);
  }
});

test("when the submissions list fails to load the page says so and offers a retry instead of inferring who has not handed in; an unknown assigned count stays unknown", async ({ pilot }) => {
  test.setTimeout(4 * 60_000);
  const { db, teacher } = pilot;
  const instance = await essay(pilot);
  const students = await db.user.findMany({ where: { classId: pilot.classId, role: "student" }, select: { id: true } });
  await graded(pilot, instance, students[0].id);

  let failing = true;
  await teacher.route((url) => url.pathname === "/api/submissions" && url.searchParams.has("taskInstanceId"), (route) =>
    failing ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ success: false, error: { code: "INTERNAL", message: "服务器开小差" } }) }) : route.continue(),
  );
  await teacher.setViewportSize({ width: 1440, height: 900 });
  await teacher.goto(`/teacher/instances/${instance.id}`);
  const summary = teacher.getByTestId("progress-summary");
  await expect(summary.getByTestId("progress-load-error")).toBeVisible({ timeout: 30_000 });
  await expect(teacher.getByText(/人未交/)).toHaveCount(0);
  await expect(summary.getByTestId("progress-missing")).toHaveCount(0);
  await teacher.getByRole("tab", { name: /提交列表/ }).click();
  await expect(teacher.getByTestId("submissions-load-error")).toBeVisible();
  await expect(teacher.getByTestId("progress-board")).toHaveCount(0);

  failing = false;
  await teacher.getByTestId("submissions-load-error").getByRole("button", { name: "重试" }).click();
  await expect(teacher.getByTestId("progress-group-releasable").locator("[data-submission-id]")).toHaveCount(1, { timeout: 15_000 });
  await expect(summary.getByTestId("progress-missing")).toContainText(`还有 ${students.length - 1} 人未交`);
  await teacher.unroute((url) => url.pathname === "/api/submissions" && url.searchParams.has("taskInstanceId"));

  // Assigned to groups: the page cannot know how many were assigned, so it does not borrow the class size or the hand-in count.
  const group = await db.studentGroup.findFirst({ select: { id: true } });
  await db.taskInstance.update({ where: { id: instance.id }, data: { groupIds: [group?.id ?? randomUUID()] } });
  try {
    await teacher.goto(`/teacher/instances/${instance.id}`);
    await expect(teacher.getByText("指派人数未知").first()).toBeVisible({ timeout: 30_000 });
    await expect(summary.getByTestId("progress-missing")).toContainText("按分组布置");
    await expect(teacher.getByText(/指派 \d+ 人/)).toHaveCount(0);
  } finally {
    await db.taskInstance.update({ where: { id: instance.id }, data: { groupIds: [] } });
  }
});

import { randomUUID } from "node:crypto";
import type { Page, Request } from "@playwright/test";
import { test, expect, createPublished, type Pilot } from "./fixtures";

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
    await expect(col("review").getByRole("button", { name: "逐份复核 1" })).toBeVisible();
    await expect(col("unscored").locator(`[data-submission-id="${grading.id}"]`).getByRole("button")).toHaveCount(0);
    await expect(col("unscored").getByRole("button", { name: "逐份批改 2" })).toBeVisible();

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

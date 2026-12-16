import { test, expect, login, createPublished } from "./fixtures";
import { FEATURES } from "@/lib/features/registry";

// 试做功能的记录本来就带任务编号（见 agent_docs/feature-flags.md），这里只查功能目录的页面记录
const TRIAL_FEATURES = FEATURES.map((f) => f.key);

// 体检第 4 批 F1：功能目录 + 自动使用记录（记录到人，只有管理员能看）。
// 真浏览器打开页面、切标签、发布任务后，数据库里按人记下「哪个功能、什么时候」，不存地址和内容；
// 管理员在「功能使用」页能看到人数和是谁用的，老师和学生看不到。
// 服务端对同一人同一功能 30 分钟只记一次打开，所以这里查「最近 31 分钟内有记录」，不查「这次新增」。
test("pages, tabs and publishing are recorded per person; only admins can see who used what", async ({ pilot, browser }) => {
  test.setTimeout(3 * 60_000);
  const { db, teacher, student, courseId } = pilot;
  const teacherUser = await db.user.findUniqueOrThrow({ where: { email: "teacher1@finsim.edu.cn" } });
  const recent = new Date(Date.now() - 31 * 60_000);
  const has = (userId: string, feature: string, action = "open") =>
    expect
      .poll(() => db.usageEvent.count({ where: { userId, feature, action, createdAt: { gte: recent } } }), { timeout: 15_000 })
      .toBeGreaterThan(0);

  await student.goto("/grades");
  await has(pilot.studentId, "student_grades");
  await student.goto(`/courses/${courseId}`);
  await has(pilot.studentId, "student_course_content");
  await student.getByRole("tab", { name: "成绩" }).click();
  await has(pilot.studentId, "student_course_grades");

  await teacher.goto(`/teacher/courses/${courseId}`);
  await has(teacherUser.id, "course_structure");
  await teacher.getByRole("tab", { name: "数据分析" }).click();
  await has(teacherUser.id, "course_analytics");

  const before = await db.usageEvent.count({ where: { userId: teacherUser.id, feature: "publish_task", action: "publish" } });
  await createPublished(pilot, {
    taskType: "subjective", subjectiveConfig: { prompt: "写一份预算" }, scoringCriteria: [{ name: "完整性", maxPoints: 100, order: 0 }],
  });
  await expect
    .poll(() => db.usageEvent.count({ where: { userId: teacherUser.id, feature: "publish_task", action: "publish" } }))
    .toBe(before + 1);

  // 只记谁、何时、哪个功能：不存地址、对象和内容
  const rows = await db.usageEvent.findMany({
    where: { userId: { in: [teacherUser.id, pilot.studentId] }, createdAt: { gte: recent }, feature: { notIn: TRIAL_FEATURES } },
  });
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    expect(row.targetId, row.feature).toBeNull();
    expect(row.metadata, row.feature).toBeNull();
  }
  // 学生不能冒充老师记老师的功能
  const forged = await student.request.post("/api/usage/track", { data: { feature: "grading" } });
  expect((await forged.json()).data).toEqual({ recorded: false, reason: "ROLE_NOT_ALLOWED" });

  // 只有管理员能看
  expect((await teacher.request.get("/api/admin/usage")).status()).toBe(403);
  expect((await student.request.get("/api/admin/usage/student_grades")).status()).toBe(403);
  const admin = await login(browser, "admin@finsim.edu.cn");
  try {
    await admin.goto("/admin/usage");
    await expect(admin.getByRole("heading", { name: "哪些功能有人用" })).toBeVisible();
    const row = admin.locator("tr", { has: admin.getByText("我的成绩", { exact: true }) });
    await expect(row).toContainText("学生");
    await row.getByRole("button", { name: "谁用过" }).click();
    await expect(admin.getByText("student1@finsim.edu.cn")).toBeVisible();
  } finally {
    await admin.context().close();
  }
});

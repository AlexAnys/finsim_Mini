import { test, expect, api, createPublished, login } from "./fixtures";

interface Health { functions: Array<{ key: string; name: string; incident: { failures: number; affected: number | null; reasons: Array<{ signature: string }> } | null }> }

// 功能出问题要有人知道：页面崩掉记到功能上；统计对账在真实数据库上跑，既抓得到坏数据，也不冤枉对的数字。
test("page crashes and wrong statistics are noticed, and only admins see the review", async ({ pilot, browser }) => {
  test.setTimeout(3 * 60_000);
  const { db, student, teacher } = pilot;
  const started = new Date();
  const essay = { taskType: "subjective", subjectiveConfig: { prompt: "写一份预算" }, scoringCriteria: [{ name: "完整性", maxPoints: 100, order: 0 }] };
  const instance = await createPublished(pilot, essay);
  // 老任务发给全班时，小组这一栏在数据库里是 NULL，不是空数组
  await db.$executeRaw`UPDATE "TaskInstance" SET "groupIds" = NULL WHERE id = ${instance.id}`;
  const students = await db.user.findMany({ where: { classId: pilot.classId, role: "student" }, orderBy: { email: "asc" }, select: { id: true } });
  // 交两次、重交还没批、没批完的，都是统计里容易算错的情况
  const hand = (student: number, status: "graded" | "submitted" | "failed", score: number | null, minutesAgo: number, released = false) => {
    const at = new Date(Date.now() - minutesAgo * 60_000);
    return db.submission.create({ data: { studentId: students[student].id, taskId: instance.taskId, taskInstanceId: instance.id, taskType: "subjective",
      status, score, maxScore: 100, submittedAt: at, gradedAt: status === "graded" ? at : null, releasedAt: released ? at : null } });
  };
  await hand(0, "graded", 90, 30, true);
  await hand(0, "graded", 47.5, 20, true);
  await hand(1, "graded", 60, 20, true);
  await hand(1, "submitted", null, 10);
  await hand(2, "failed", null, 10);
  // 这一份是坏数据：标了已批改却没有分数
  await hand(3, "graded", null, 5);

  const admin = await login(browser, "admin@finsim.edu.cn");
  // 一个学生的浏览器报错不开单，要有别人也遇到；同一个人短时间内连报几次只算一次
  const classmate = await login(browser, "student2@finsim.edu.cn");
  const third = await login(browser, "student3@finsim.edu.cn");
  try {
    for (const [page, code] of [[student, "TypeError"], [student, "RangeError"], [classmate, "TypeError"], [third, "TypeError"]] as const) {
      const sent = await api(page.request, "post", "/api/usage/failure", { path: `/sim/${instance.id}`, kind: "page", code });
      expect(sent).toEqual({ recorded: true });
    }
    expect((await teacher.request.post("/api/usage/failure", { data: { path: "/teacher/dashboard", kind: "page", code: "学生的作答" } })).status()).toBe(400);

    const health = await api(admin.request, "get", "/api/cron/feature-health") as Health;
    const find = (key: string) => health.functions.find((f) => f.key === key);
    expect(find("feature:simulation")).toMatchObject({ name: "模拟对话", incident: { failures: 3, affected: 3 } });
    // 只报那份坏数据；别的数字都和数据库对得上
    expect(find("feature:stats")?.incident?.reasons.map((r) => r.signature)).toEqual(["STATS_GRADED_NO_SCORE"]);
    expect(JSON.stringify(health)).not.toContain(instance.id);

    await admin.goto("/admin/usage");
    await expect(admin.getByRole("heading", { name: "要看一看的功能" })).toBeVisible();
    await expect(admin.getByRole("listitem").filter({ hasText: "统计数字和数据库里重算的对不上（STATS_GRADED_NO_SCORE）" })).toContainText("留着，修好就行");
    expect((await teacher.request.get("/api/cron/feature-health")).status()).toBe(401);
    expect((await teacher.request.get("/api/admin/usage")).status()).toBe(403);
  } finally {
    await db.usageEvent.deleteMany({ where: { action: "failed", createdAt: { gte: started } } });
    await Promise.all([admin.context().close(), classmate.context().close(), third.context().close()]);
  }
});

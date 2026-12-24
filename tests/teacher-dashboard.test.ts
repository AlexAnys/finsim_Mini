import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    course: { findMany: vi.fn() },
    taskInstance: { findMany: vi.fn() },
    submission: { findMany: vi.fn(), count: vi.fn() },
    announcement: { findMany: vi.fn() },
    scheduleSlot: { findMany: vi.fn() },
  },
}));

import { prisma } from "@/lib/db/prisma";
import { getTeacherDashboard, getUnreleasedGrades } from "@/lib/services/dashboard.service";

describe("getTeacherDashboard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (prisma.course.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (prisma.submission.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (prisma.submission.count as ReturnType<typeof vi.fn>).mockResolvedValue(0);
    (prisma.announcement.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (prisma.scheduleSlot.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it("includes standalone task instances via OR on createdBy (courseId=null safe)", async () => {
    await getTeacherDashboard("teacher-1");

    const call = (prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(call.where.OR).toBeDefined();
    expect(call.where.OR).toEqual([
      // standalone（courseId=null）或非归档课程的本人实例
      { createdBy: "teacher-1", OR: [{ courseId: null }, { course: { deletedAt: null } }] },
      {
        course: {
          AND: [
            { OR: [{ createdBy: "teacher-1" }, { teachers: { some: { teacherId: "teacher-1" } } }] },
            { deletedAt: null },
          ],
        },
      },
    ]);
  });

  it("任务不只取最近 50 个：首页的任务数、完成率、均分都拿这份列表来算", async () => {
    await getTeacherDashboard("teacher-1");
    expect((prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mock.calls[0][0]).not.toHaveProperty("take");
  });

  it("counts draft/published from returned task instances (including standalone ones)", async () => {
    (prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: "ti-1", status: "draft", courseId: null },
      { id: "ti-2", status: "published", courseId: "course-1" },
      { id: "ti-3", status: "published", courseId: null },
    ]);

    const dashboard = await getTeacherDashboard("teacher-1");
    expect(dashboard.stats.draftCount).toBe(1);
    expect(dashboard.stats.publishedCount).toBe(2);
  });

  it("attaches live analytics (avgScore + submissionCount) computed from graded submissions", async () => {
    (prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: "ti-A", status: "published", courseId: "c1" },
      { id: "ti-B", status: "published", courseId: "c1" },
      { id: "ti-C", status: "published", courseId: "c1" }, // no graded subs
      { id: "ti-D", status: "published", courseId: "c1" }, // graded against different maxima
    ]);
    // Two graded subs on ti-A (80%, 60% -> avg 70), one on ti-B (50%).
    (prisma.submission.findMany as ReturnType<typeof vi.fn>).mockImplementation(
      (args: { where?: { status?: string } }) => {
        if (args?.where?.status === "graded") {
          return Promise.resolve([
            { taskInstanceId: "ti-A", studentId: "s1", status: "graded", score: 80, maxScore: 100 },
            { taskInstanceId: "ti-A", studentId: "s2", status: "graded", score: 60, maxScore: 100 },
            { taskInstanceId: "ti-B", studentId: "s1", status: "graded", score: 5, maxScore: 10 },
            { taskInstanceId: "ti-D", studentId: "s1", status: "graded", score: 5, maxScore: 10 },
            { taskInstanceId: "ti-D", studentId: "s2", status: "graded", score: 10, maxScore: 20 },
          ]);
        }
        return Promise.resolve([]);
      },
    );

    const dashboard = await getTeacherDashboard("teacher-1");
    const byId = Object.fromEntries(
      dashboard.taskInstances.map((ti) => [ti.id, ti.analytics]),
    );
    // D6: one task shows its raw average out of the full mark, but only when every graded copy has the same full mark.
    expect(byId["ti-A"]).toEqual({ avgScore: 70, avgRaw: 70, maxScore: 100, submissionCount: 2, lowScoreStudentCount: 0 });
    expect(byId["ti-B"]).toEqual({ avgScore: 50, avgRaw: 5, maxScore: 10, submissionCount: 1, lowScoreStudentCount: 1 });
    expect(byId["ti-C"]).toBeNull();
    expect(byId["ti-D"]).toMatchObject({ avgScore: 50, avgRaw: null, maxScore: null });
  });

  it("counts low scorers by each student's latest grade, and submitters once per student (audit 4-4, 4-8)", async () => {
    (prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: "ti-A", status: "published", courseId: "c1" },
    ]);
    (prisma.submission.findMany as ReturnType<typeof vi.fn>).mockImplementation(
      (args: { where?: { status?: string }; distinct?: string[] }) => {
        if (args?.where?.status === "graded") {
          return Promise.resolve([
            // ordered by submittedAt asc: s1 retried 40 → 90, s2 stays at 30
            { taskInstanceId: "ti-A", studentId: "s1", status: "graded", score: 40, maxScore: 100 },
            { taskInstanceId: "ti-A", studentId: "s2", status: "graded", score: 30, maxScore: 100 },
            { taskInstanceId: "ti-A", studentId: "s1", status: "graded", score: 90, maxScore: 100 },
          ]);
        }
        if (args?.distinct) {
          return Promise.resolve([
            { taskInstanceId: "ti-A", studentId: "s1" },
            { taskInstanceId: "ti-A", studentId: "s2" },
          ]);
        }
        return Promise.resolve([]);
      },
    );

    const dashboard = await getTeacherDashboard("teacher-1");
    expect(dashboard.taskInstances[0].analytics?.lowScoreStudentCount).toBe(1);
    expect(dashboard.taskInstances[0].submittedStudentCount).toBe(2);
    const calls = (prisma.submission.findMany as ReturnType<typeof vi.fn>).mock.calls.map(([a]) => a);
    expect(calls.find((a) => a?.distinct)?.distinct).toEqual(["taskInstanceId", "studentId"]);
  });

  it("returns every submission of the last 9 weeks for the weekly numbers, not only the latest 10 (audit 4-3)", async () => {
    await getTeacherDashboard("teacher-1");
    const calls = (prisma.submission.findMany as ReturnType<typeof vi.fn>).mock.calls.map(([a]) => a);
    const period = calls.find((a) => a?.select?.gradedAt && !a?.where?.taskInstanceId);
    expect(period).toBeDefined();
    expect(period.take).toBeUndefined();
  });

  it("scopes live analytics query to the returned instance ids only", async () => {
    (prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: "ti-1", status: "published", courseId: "c1" },
      { id: "ti-2", status: "published", courseId: "c1" },
    ]);

    await getTeacherDashboard("teacher-1");

    const findManyCalls = (prisma.submission.findMany as ReturnType<typeof vi.fn>).mock.calls;
    const liveCall = findManyCalls.find(
      ([args]) => args?.where?.taskInstanceId?.in,
    );
    expect(liveCall).toBeDefined();
    expect(liveCall![0].where.taskInstanceId.in).toEqual(["ti-1", "ti-2"]);
    expect(liveCall![0].where.status).toBe("graded");
  });
});

// 体检 D7：「需审核」把已批改、还没公布的算进去，并能按任务列出来一键公布
describe("unreleased grades on the teacher dashboard", () => {
  const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.clearAllMocks();
    m(prisma.course.findMany).mockResolvedValue([]);
    m(prisma.taskInstance.findMany).mockResolvedValue([]);
    m(prisma.submission.findMany).mockResolvedValue([]);
    m(prisma.announcement.findMany).mockResolvedValue([]);
    m(prisma.scheduleSlot.findMany).mockResolvedValue([]);
  });

  it("counts graded-but-unreleased in the teacher's scope, leaving out ones the teacher pulled back", async () => {
    m(prisma.submission.count).mockImplementation(async (args: { where: Record<string, unknown> }) =>
      args.where.releasedAt !== null ? 0 : args.where.releaseSuppressedAt === null ? 4 : 3,
    );
    const dashboard = await getTeacherDashboard("teacher-1");
    expect(dashboard.stats.unreleasedCount).toBe(4);
    // Graded, marked "not released automatically", not waiting for review: counted on their own so the teacher
    // sees on the home page that students cannot see these yet. Same scope as the ones that can be released in one go.
    expect(dashboard.stats.heldUnreleasedCount).toBe(3);
    const wheres = m(prisma.submission.count).mock.calls.map((c) => c[0].where);
    const heldWhere = wheres.find((w) => w.releasedAt === null && w.releaseSuppressedAt !== null);
    expect(heldWhere).toMatchObject({ deletedAt: null, status: "graded", releasedAt: null, releaseSuppressedAt: { not: null }, reviewReason: null });
    const where = wheres.find((w) => w.releasedAt === null && w.releaseSuppressedAt === null);
    expect(heldWhere.OR).toEqual(where.OR);
    expect(where).toMatchObject({ deletedAt: null, status: "graded", releasedAt: null, releaseSuppressedAt: null });
    // Same scope as who may release them (assertTaskInstanceWritable), so 「全部公布」 never hits a forbidden one:
    // a task the teacher published (even from someone else's template), or one in a course they teach; standalone
    // work falls back to the template's creator.
    expect(where.OR).toEqual([
      { taskInstanceId: null, task: { creatorId: "teacher-1" } },
      { taskInstance: { createdBy: "teacher-1", OR: [{ courseId: null }, { course: { deletedAt: null } }] } },
      { taskInstance: { course: expect.objectContaining({ AND: expect.any(Array) }) } },
    ]);
  });

  it("lists them grouped by task, newest first, capped at the batch-release limit", async () => {
    // more than fits on one page: the total still says how many there really are
    m(prisma.submission.count).mockImplementation(async (args: { where: { releaseSuppressedAt: unknown } }) => args.where.releaseSuppressedAt !== null ? 620 : 3);
    const held = [
      { id: "h1", task: { taskName: "T" }, taskInstance: { id: "ti-1", title: "预算作业", class: { name: "金融1班" } } },
      { id: "h2", task: { taskName: "T" }, taskInstance: { id: "ti-1", title: "预算作业", class: { name: "金融1班" } } },
      { id: "h3", task: { taskName: "独立任务" }, taskInstance: null },
    ];
    m(prisma.submission.findMany).mockImplementation(async (args: { where: { releaseSuppressedAt: unknown } }) => args.where.releaseSuppressedAt !== null ? held : [
      { id: "s1", score: 56, maxScore: 70, gradedAt: new Date(), student: { name: "张三" }, task: { taskName: "T" }, taskInstance: { id: "ti-1", title: "预算作业", class: { name: "金融1班" } } },
      { id: "s2", score: 60, maxScore: 70, gradedAt: new Date(), student: { name: "李四" }, task: { taskName: "T" }, taskInstance: { id: "ti-1", title: "预算作业", class: { name: "金融1班" } } },
      { id: "s3", score: 8, maxScore: 9, gradedAt: new Date(), student: { name: "王五" }, task: { taskName: "Q" }, taskInstance: { id: "ti-2", title: "测验", class: { name: "金融1班" } } },
    ]);
    const out = await getUnreleasedGrades("teacher-1");
    expect(m(prisma.submission.findMany).mock.calls[0][0]).toMatchObject({ take: 500, orderBy: { gradedAt: "desc" } });
    expect(out.total).toBe(3);
    expect(out.groups.map((g) => [g.instanceId, g.submissions.map((s) => s.id)])).toEqual([
      ["ti-1", ["s1", "s2"]],
      ["ti-2", ["s3"]],
    ]);
    expect(out.groups[0].submissions[0]).toEqual({ id: "s1", studentName: "张三", score: 56, maxScore: 70 });
    // The ones that are not released automatically never join the one-click list; they are counted per task with a way in.
    expect(out.groups.flatMap((g) => g.submissions.map((s) => s.id))).not.toContain("h1");
    expect(out.held).toEqual({ total: 620, tasks: [
      { instanceId: "ti-1", title: "预算作业", className: "金融1班", count: 2 },
      { instanceId: null, title: "独立任务", className: null, count: 1 },
    ] });
  });
});

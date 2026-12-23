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
import { getStudentDashboard } from "@/lib/services/dashboard.service";

describe("getStudentDashboard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (prisma.course.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (prisma.submission.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (prisma.announcement.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (prisma.scheduleSlot.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it("queries taskInstances scoped strictly to the student's classId (no cross-class leakage)", async () => {
    (prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    await getStudentDashboard("student-1", "class-A");

    const call = (prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mock.calls[0][0];
    // Unit 3: 拉 published + closed，但 closed 后续会按"我有 submission"过滤
    // U3-归档: 加 OR[courseId=null | course.deletedAt=null]，已归档课程任务对学生消失（保留 standalone）
    expect(call.where).toEqual({
      classId: "class-A",
      status: { in: ["published", "closed"] },
      OR: [{ courseId: null }, { course: { deletedAt: null } }],
    });
  });

  it("Unit 3: closed instance with my submission is kept; closed without is dropped", async () => {
    const now = new Date();
    const past = new Date(now.getTime() - 24 * 3600 * 1000);
    (prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: "ti-pub", classId: "class-A", status: "published", dueAt: past, attemptsAllowed: null, task: {}, course: {} },
      { id: "ti-closed-mine", classId: "class-A", status: "closed", dueAt: past, attemptsAllowed: null, task: {}, course: {} },
      { id: "ti-closed-other", classId: "class-A", status: "closed", dueAt: past, attemptsAllowed: null, task: {}, course: {} },
    ]);
    (prisma.submission.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: "sub-1", taskId: "t1", taskInstanceId: "ti-closed-mine", status: "graded", score: 80, maxScore: 100, submittedAt: past, gradedAt: past, releasedAt: past },
    ]);

    const result = await getStudentDashboard("student-1", "class-A");
    const ids = result.tasks.map((t) => t.id);
    expect(ids).toContain("ti-pub");
    expect(ids).toContain("ti-closed-mine");
    expect(ids).not.toContain("ti-closed-other");
    const mine = result.tasks.find((t) => t.id === "ti-closed-mine");
    expect(mine?.latestSubmissionId).toBe("sub-1");
  });

  it("does not leak tasks assigned to other classes of the same course", async () => {
    const now = new Date();
    const future = new Date(now.getTime() + 24 * 3600 * 1000);
    (prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mockImplementation(
      (args: { where: { classId: string; status: string } }) => {
        const all = [
          { id: "ti-A", classId: "class-A", status: "published", dueAt: future, attemptsAllowed: null, task: {}, course: {} },
          { id: "ti-B", classId: "class-B", status: "published", dueAt: future, attemptsAllowed: null, task: {}, course: {} },
        ];
        return Promise.resolve(all.filter((t) => t.classId === args.where.classId));
      }
    );

    const result = await getStudentDashboard("student-1", "class-B");

    expect(result.tasks).toHaveLength(1);
    expect(result.tasks[0].id).toBe("ti-B");
    expect(result.tasks.find((t) => t.id === "ti-A")).toBeUndefined();
  });
});

describe("getStudentDashboard · grades the student can see (audit 4-7, 4-9)", () => {
  const day = 24 * 3600 * 1000;
  const future = new Date(Date.now() + 7 * day);
  beforeEach(() => {
    vi.clearAllMocks();
    (prisma.course.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (prisma.announcement.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (prisma.scheduleSlot.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it("a graded submission the teacher has not released reads as submitted, never as graded", async () => {
    const past = new Date(Date.now() - day);
    (prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: "ti-hidden", classId: "class-A", status: "published", dueAt: future, attemptsAllowed: null, task: {}, course: { id: "c1" } },
      { id: "ti-open", classId: "class-A", status: "published", dueAt: future, attemptsAllowed: null, task: {}, course: { id: "c1" } },
    ]);
    (prisma.submission.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: "s1", taskInstanceId: "ti-hidden", status: "graded", score: 40, maxScore: 50, submittedAt: past, releasedAt: null, taskInstance: { courseId: "c1", course: { deletedAt: null } } },
      { id: "s2", taskInstanceId: "ti-open", status: "graded", score: 45, maxScore: 50, submittedAt: past, releasedAt: past, taskInstance: { courseId: "c1", course: { deletedAt: null } } },
    ]);

    const result = await getStudentDashboard("student-1", "class-A");
    const hidden = result.tasks.find((t) => t.id === "ti-hidden")!;
    expect(hidden.studentStatus).toBe("submitted");
    expect(hidden.latestScore).toBeNull();
    expect(result.tasks.find((t) => t.id === "ti-open")!.studentStatus).toBe("graded");
  });

  it("a failed grading reads as submitted to the student, in the task list and in recent submissions (owner decision 12-18)", async () => {
    const past = new Date(Date.now() - day);
    (prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: "ti-failed", classId: "class-A", status: "published", dueAt: future, attemptsAllowed: null, task: {}, course: { id: "c1" } },
    ]);
    (prisma.submission.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: "s1", taskInstanceId: "ti-failed", status: "failed", score: 0, maxScore: 50, submittedAt: past, releasedAt: null, taskInstance: { courseId: "c1", course: { deletedAt: null } } },
    ]);

    const result = await getStudentDashboard("student-1", "class-A");
    expect(result.tasks.find((t) => t.id === "ti-failed")!.studentStatus).toBe("submitted");
    expect(result.recentSubmissions[0]).toMatchObject({ id: "s1", status: "submitted", score: null, maxScore: null });
  });

  it("最近成绩不列已归档课程的：成绩页里没有这一份，点过去会落到别的", async () => {
    const past = new Date(Date.now() - day);
    const sub = (id: string, deletedAt: Date | null) => ({ id, taskInstanceId: id, status: "graded", score: 8, maxScore: 10, submittedAt: past, releasedAt: past, taskInstance: { courseId: id, course: { deletedAt } } });
    (prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (prisma.submission.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([sub("archived", past), sub("current", null)]);
    expect((await getStudentDashboard("student-1", "class-A")).recentSubmissions.map((s) => s.id)).toEqual(["current"]);
  });

  it("before release every state behind a submission reads the same: waiting, grading, failed, graded and held for review (owner decision 12-18)", async () => {
    const past = new Date(Date.now() - day);
    const states = [{ status: "submitted" }, { status: "grading" }, { status: "failed", score: 0 }, { status: "graded", score: 40, gradedAt: past }, { status: "graded", score: null, gradedAt: past, reviewReason: "x" }];
    (prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mockResolvedValue(
      states.map((_, i) => ({ id: `ti-${i}`, classId: "class-A", status: "published", dueAt: future, attemptsAllowed: null, task: {}, course: { id: "c1" } })),
    );
    (prisma.submission.findMany as ReturnType<typeof vi.fn>).mockResolvedValue(
      states.map((state, i) => ({ id: "s", taskInstanceId: `ti-${i}`, score: null, maxScore: 50, gradedAt: null, submittedAt: past, releasedAt: null, taskInstance: { courseId: "c1", course: { deletedAt: null } }, ...state })),
    );

    const result = await getStudentDashboard("student-1", "class-A");
    expect(result.tasks.map((t) => t.studentStatus)).toEqual(states.map(() => "submitted"));
    const seen = result.recentSubmissions.map(({ status, score, maxScore, gradedAt }) => JSON.stringify({ status, score, maxScore, gradedAt }));
    expect(new Set(seen)).toEqual(new Set([JSON.stringify({ status: "submitted", score: null, maxScore: null, gradedAt: null })]));
  });

  it("averages every released submission, not only the latest 10, per course and overall", async () => {
    const past = new Date(Date.now() - 30 * day);
    (prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const subs = [
      // 12 released in course c1 at 50% and 100% alternately → 75; one unreleased and one in an archived course are left out
      ...Array.from({ length: 12 }, (_, i) => ({
        id: `r${i}`, taskInstanceId: `ti-${i}`, status: "graded", score: i % 2 ? 10 : 5, maxScore: 10, submittedAt: past, releasedAt: past,
        taskInstance: { courseId: "c1", course: { deletedAt: null } },
      })),
      { id: "u1", taskInstanceId: "ti-u", status: "graded", score: 0, maxScore: 10, submittedAt: past, releasedAt: null, taskInstance: { courseId: "c1", course: { deletedAt: null } } },
      { id: "a1", taskInstanceId: "ti-a", status: "graded", score: 0, maxScore: 10, submittedAt: past, releasedAt: past, taskInstance: { courseId: "c-old", course: { deletedAt: past } } },
      { id: "c2", taskInstanceId: "ti-c2", status: "graded", score: 3, maxScore: 10, submittedAt: past, releasedAt: past, taskInstance: { courseId: "c2", course: { deletedAt: null } } },
    ];
    (prisma.submission.findMany as ReturnType<typeof vi.fn>).mockResolvedValue(subs);

    const result = await getStudentDashboard("student-1", "class-A");
    expect(result.recentSubmissions).toHaveLength(10);
    expect(result.gradeStats.byCourse.c1).toEqual({ releasedCount: 12, avgPercent: 75 });
    expect(result.gradeStats.byCourse.c2).toEqual({ releasedCount: 1, avgPercent: 30 });
    expect(result.gradeStats.byCourse["c-old"]).toBeUndefined();
    // (12 × 75 + 30) / 13 = 71.5 → 72
    expect(result.gradeStats.overall).toEqual({ releasedCount: 13, avgPercent: 72 });
  });

  it("lists submissions from the last 8 days so the page can count this week in the student's own time zone", async () => {
    (prisma.taskInstance.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const recent = new Date(Date.now() - 2 * day);
    const old = new Date(Date.now() - 9 * day);
    (prisma.submission.findMany as ReturnType<typeof vi.fn>).mockResolvedValue([
      ...Array.from({ length: 11 }, (_, i) => ({ id: `n${i}`, taskInstanceId: null, status: "submitted", score: null, maxScore: null, submittedAt: recent, releasedAt: null, taskInstance: null })),
      { id: "o1", taskInstanceId: null, status: "submitted", score: null, maxScore: null, submittedAt: old, releasedAt: null, taskInstance: null },
    ]);

    const result = await getStudentDashboard("student-1", "class-A");
    expect(result.weekSubmissions).toHaveLength(11);
    expect(result.weekSubmissions[0]).toEqual({ id: "n0", submittedAt: recent });
  });
});

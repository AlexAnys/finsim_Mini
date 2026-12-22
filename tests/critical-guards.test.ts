import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 交卷、公布、归属和角色这几道关，一旦有人改掉，单元测试要当场失败。
 * 2026-12 体检时逐条故意去掉，这里的大多数当时没有单元测试拦住。
 * 批量公布只发批完的、需复核的不发，由 simulation-transcript-review.test.ts 守住；
 * 批改途中老师改了公布设置，由 grading-order.test.ts 守住。
 */
const { authMock } = vi.hoisted(() => ({ authMock: vi.fn() }));

vi.mock("@/lib/auth/auth.config", () => ({ auth: authMock }));
vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    task: { findUnique: vi.fn(), update: vi.fn() },
    quizQuestion: { count: vi.fn() },
    scoringCriterion: { count: vi.fn() },
    taskInstance: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    course: { findUnique: vi.fn() },
    courseTeacher: { findUnique: vi.fn() },
    studentGroupMember: { findFirst: vi.fn() },
    submission: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), count: vi.fn(), update: vi.fn(), updateMany: vi.fn(), updateManyAndReturn: vi.fn() },
    subjectiveSubmission: { create: vi.fn() },
    asyncJob: { create: vi.fn(), findFirst: vi.fn() },
    auditLog: { create: vi.fn() },
  },
}));
vi.mock("@/lib/services/async-job.service", () => ({ scheduleAsyncJob: vi.fn() }));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/services/insight-invalidation", () => ({ invalidateSubmissionInsights: vi.fn(async () => {}) }));
vi.mock("@/lib/services/notification.service", () => ({ notifyGradesReleased: vi.fn(async () => 1) }));
vi.mock("@/lib/services/usage.service", () => ({ recordUsage: vi.fn(async () => {}) }));

import { requireRole } from "@/lib/auth/guards";
import { prisma } from "@/lib/db/prisma";
import { computeReleasedAtForGrading } from "@/lib/services/grading.service";
import { notifyGradesReleased } from "@/lib/services/notification.service";
import { autoReleaseSubmissions, batchReleaseSubmissions, releaseSubmission, unreleaseSubmission } from "@/lib/services/release.service";
import { createSubmission } from "@/lib/services/submission.service";
import { updateTask } from "@/lib/services/task.service";

const fn = (value: unknown) => value as ReturnType<typeof vi.fn>;
const owner = { id: "teacher-owner", role: "teacher" };
const outsider = { id: "teacher-outsider", role: "teacher" };

beforeEach(() => {
  vi.resetAllMocks();
  fn(prisma.$transaction).mockImplementation(async (callback: (tx: unknown) => unknown) => callback(prisma));
  fn(prisma.$queryRaw).mockResolvedValue([]);
  // 任务实例属于 owner 的课程；outsider 既不是课程创建者也不是协作老师
  fn(prisma.course.findUnique).mockResolvedValue({ id: "course", createdBy: owner.id });
  fn(prisma.courseTeacher.findUnique).mockResolvedValue(null);
});

describe("交卷", () => {
  const input = { requestId: "request", taskId: "task", taskInstanceId: "instance", taskType: "subjective" as const, textAnswer: "完整答案", taskVersion: 1 };
  const instance = {
    id: "instance", taskId: "task", taskType: "subjective", status: "published", classId: "class", contentVersion: 1,
    attemptsAllowed: 1, groupIds: [] as string[], course: null, taskSnapshot: null,
    task: { id: "task", taskName: "报告", taskType: "subjective", subjectiveConfig: { allowedAttachmentTypes: [] }, scoringCriteria: [], quizQuestions: [] },
  };

  beforeEach(() => {
    fn(prisma.taskInstance.findUnique).mockResolvedValue(instance);
    fn(prisma.user.findUnique).mockResolvedValue({ role: "student", classId: "class" });
    fn(prisma.submission.count).mockResolvedValue(0);
    fn(prisma.submission.create).mockResolvedValue({ id: "sub", status: "submitted" });
    fn(prisma.asyncJob.create).mockResolvedValue({ id: "job", status: "queued" });
  });

  it("本班学生可以交", async () => {
    await expect(createSubmission("student", input)).resolves.toMatchObject({ id: "sub" });
  });

  it("别班的学生不能交", async () => {
    fn(prisma.user.findUnique).mockResolvedValue({ role: "student", classId: "other-class" });
    await expect(createSubmission("student", input)).rejects.toThrow("FORBIDDEN");
    expect(prisma.submission.create).not.toHaveBeenCalled();
  });

  it("还没发布的任务不能交", async () => {
    fn(prisma.taskInstance.findUnique).mockResolvedValue({ ...instance, status: "draft" });
    await expect(createSubmission("student", input)).rejects.toThrow("TASK_NOT_PUBLISHED");
    expect(prisma.submission.create).not.toHaveBeenCalled();
  });

  it("老师就算挂在这个班，也不能当学生交卷", async () => {
    fn(prisma.user.findUnique).mockResolvedValue({ role: "teacher", classId: "class" });
    await expect(createSubmission("teacher", input)).rejects.toThrow("FORBIDDEN");
    expect(prisma.submission.create).not.toHaveBeenCalled();
  });

  it("只发给某个小组的任务，组外的同班学生不能交", async () => {
    fn(prisma.taskInstance.findUnique).mockResolvedValue({ ...instance, groupIds: ["group"] });
    fn(prisma.studentGroupMember.findFirst).mockResolvedValue(null);
    await expect(createSubmission("student", input)).rejects.toThrow("FORBIDDEN");
    expect(prisma.submission.create).not.toHaveBeenCalled();
  });
});

describe("公布成绩", () => {
  const graded = { id: "sub", status: "graded", releasedAt: null, releaseSuppressedAt: null, deletedAt: null, taskInstanceId: "instance", studentId: "student", reviewReason: null };

  beforeEach(() => {
    fn(prisma.taskInstance.findUnique).mockResolvedValue({ id: "instance", courseId: "course", createdBy: owner.id });
    fn(prisma.submission.findUnique).mockResolvedValue(graded);
    fn(prisma.submission.findMany).mockResolvedValue([graded]);
    fn(prisma.submission.update).mockResolvedValue({ ...graded, releasedAt: new Date() });
    fn(prisma.submission.updateManyAndReturn).mockResolvedValue([{ id: "sub" }]);
  });

  it("老师可以公布自己课程里批完的作答", async () => {
    await releaseSubmission("sub", owner);
    expect(prisma.submission.update).toHaveBeenCalledTimes(1);
    expect(notifyGradesReleased).toHaveBeenCalledWith(["sub"]);
  });

  it.each([
    ["公布单份", () => releaseSubmission("sub", outsider)],
    ["批量公布", () => batchReleaseSubmissions(["sub"], outsider, true)],
    ["撤回公布", () => unreleaseSubmission("sub", outsider)],
    ["批量撤回", () => batchReleaseSubmissions(["sub"], outsider, false)],
  ])("别的老师不能%s", async (_name, act) => {
    await expect(act()).rejects.toThrow("FORBIDDEN");
    expect(prisma.submission.update).not.toHaveBeenCalled();
    expect(prisma.submission.updateMany).not.toHaveBeenCalled();
    expect(prisma.submission.updateManyAndReturn).not.toHaveBeenCalled();
    expect(notifyGradesReleased).not.toHaveBeenCalled();
  });

  it.each(["submitted", "grading", "failed"])("还没出分（%s）的作答不能公布", async (status) => {
    fn(prisma.submission.findUnique).mockResolvedValue({ ...graded, status });
    await expect(releaseSubmission("sub", owner)).rejects.toThrow("SUBMISSION_NOT_GRADED");
    expect(prisma.submission.update).not.toHaveBeenCalled();
  });

  it("批改完成时：手动公布的等老师，自动公布的到点才公布", () => {
    const now = new Date("2026-12-22T08:00:00Z");
    const past = new Date("2026-12-22T07:00:00Z");
    const future = new Date("2026-12-22T09:00:00Z");
    expect(computeReleasedAtForGrading({ releaseMode: "manual", autoReleaseAt: null, now })).toBeNull();
    expect(computeReleasedAtForGrading({ releaseMode: "manual", autoReleaseAt: past, now })).toBeNull();
    expect(computeReleasedAtForGrading({ releaseMode: null, autoReleaseAt: null, now })).toBeNull();
    expect(computeReleasedAtForGrading({ releaseMode: "auto", autoReleaseAt: future, now })).toBeNull();
    expect(computeReleasedAtForGrading({ releaseMode: "auto", autoReleaseAt: past, now })).toEqual(now);
    expect(computeReleasedAtForGrading({ releaseMode: "auto", autoReleaseAt: now, now })).toEqual(now);
    expect(computeReleasedAtForGrading({ releaseMode: "auto", autoReleaseAt: null, now })).toEqual(now);
  });
});

describe("到点自动公布", () => {
  it("查的时候和写的时候都只认「自动公布」且到了时间的任务，手动公布的不碰", async () => {
    const now = new Date("2026-12-22T08:00:00Z");
    fn(prisma.submission.findMany).mockResolvedValue([{ id: "sub", taskInstanceId: "instance" }]);
    fn(prisma.submission.updateMany).mockResolvedValue({ count: 1 });
    await expect(autoReleaseSubmissions(now)).resolves.toEqual({ released: 1, instances: 1 });
    // 已公布过的（releasedAt 不为空）也不再碰，不然每次扫描都会重新公布、重复通知
    const due = {
      status: "graded", releasedAt: null, releaseSuppressedAt: null, deletedAt: null, reviewReason: null,
      taskInstance: { releaseMode: "auto", OR: [{ autoReleaseAt: null }, { autoReleaseAt: { lte: now } }] },
    };
    expect(fn(prisma.submission.findMany).mock.calls[0][0].where).toMatchObject(due);
    expect(fn(prisma.submission.updateMany).mock.calls[0][0].where).toMatchObject(due);
  });
});

describe("任务归属", () => {
  it("别的老师不能修改任务", async () => {
    fn(prisma.task.findUnique).mockResolvedValue({ id: "task", creatorId: owner.id, taskName: "测验", taskType: "quiz", requirements: null });
    await expect(updateTask("task", outsider.id, { taskName: "改名" } as Parameters<typeof updateTask>[2])).rejects.toThrow("FORBIDDEN");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.task.update).not.toHaveBeenCalled();
  });
});

describe("接口的角色检查", () => {
  const signedInAs = (role: string) => authMock.mockResolvedValue({ user: { id: "u", role, classId: null } });

  it("没登录返回 401", async () => {
    for (const session of [null, {}]) {
      authMock.mockResolvedValue(session);
      expect((await requireRole(["teacher"])).error?.status).toBe(401);
    }
  });

  it("学生进不了老师和管理员的接口", async () => {
    signedInAs("student");
    expect((await requireRole(["teacher", "admin"])).error?.status).toBe(403);
  });

  it("管理员也不能走只给学生的接口（比如交卷）", async () => {
    signedInAs("admin");
    expect((await requireRole(["student"])).error?.status).toBe(403);
    expect((await requireRole(["teacher", "admin"])).error).toBeNull();
  });

  it("老师进不了只给管理员的接口，进得了老师的接口", async () => {
    signedInAs("teacher");
    expect((await requireRole(["admin"])).error?.status).toBe(403);
    expect((await requireRole(["teacher", "admin"])).error).toBeNull();
  });
});

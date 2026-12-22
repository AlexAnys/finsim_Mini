import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 交卷、公布、归属和角色这几道关，一旦有人改掉，单元测试要当场失败。
 * 2026-12 体检时逐条故意去掉，这里的每一条当时都没有单元测试拦住。
 */
const { authMock } = vi.hoisted(() => ({ authMock: vi.fn() }));

vi.mock("@/lib/auth/auth.config", () => ({ auth: authMock }));
vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    task: { findUnique: vi.fn(), update: vi.fn() },
    taskInstance: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    course: { findUnique: vi.fn() },
    courseTeacher: { findUnique: vi.fn() },
    studentGroupMember: { findFirst: vi.fn() },
    submission: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), count: vi.fn(), update: vi.fn(), updateManyAndReturn: vi.fn() },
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
import { batchReleaseSubmissions, releaseSubmission } from "@/lib/services/release.service";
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

  it("别的老师不能公布，单份和批量都不行", async () => {
    await expect(releaseSubmission("sub", outsider)).rejects.toThrow("FORBIDDEN");
    await expect(batchReleaseSubmissions(["sub"], outsider, true)).rejects.toThrow("FORBIDDEN");
    expect(prisma.submission.update).not.toHaveBeenCalled();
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
    expect(computeReleasedAtForGrading({ releaseMode: "auto", autoReleaseAt: null, now })).toEqual(now);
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
    authMock.mockResolvedValue(null);
    expect((await requireRole(["teacher"])).error?.status).toBe(401);
  });

  it("学生进不了老师和管理员的接口", async () => {
    signedInAs("student");
    expect((await requireRole(["teacher", "admin"])).error?.status).toBe(403);
  });

  it("老师进不了只给管理员的接口，进得了老师的接口", async () => {
    signedInAs("teacher");
    expect((await requireRole(["admin"])).error?.status).toBe(403);
    expect((await requireRole(["teacher", "admin"])).error).toBeNull();
  });
});

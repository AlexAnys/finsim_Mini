import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AsyncJob } from "@prisma/client";
vi.mock("@/lib/db/prisma", () => ({ prisma: {
  $queryRaw: vi.fn(), $transaction: vi.fn(),
  taskInstance: { findUnique: vi.fn() }, user: { findUnique: vi.fn() }, quizAttempt: { findUnique: vi.fn() },
  submission: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
  subjectiveSubmission: { update: vi.fn() },
  asyncJob: { findUnique: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
  auditLog: { create: vi.fn() },
} }));
vi.mock("@/lib/services/insight-invalidation", () => ({ invalidateSubmissionInsights: vi.fn(async () => {}) }));
vi.mock("@/lib/services/notification.service", () => ({ notifyGradesReleased: vi.fn(async () => 1) }));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/auth/resource-access", () => ({ assertSubmissionReadable: vi.fn(async () => {}), assertTaskInstanceWritable: vi.fn(async () => {}) }));
vi.mock("@/lib/services/grading.service", () => ({ gradeSubmission: vi.fn() }));
import { prisma } from "@/lib/db/prisma";
import { retryAsyncJob, runAsyncJob, sweepStuckJobs } from "@/lib/services/async-job.service";
import { gradeSubmission } from "@/lib/services/grading.service";
import { notifyGradesReleased } from "@/lib/services/notification.service";
import { releaseSubmission } from "@/lib/services/release.service";
import { createSubmission, restoreSubmission, updateSubmissionGrade } from "@/lib/services/submission.service";

// 批改、公布、撤回、恢复这些步骤交错着发生时会出的错（2026-12-22 在真实数据库上逐个复现过）。
const fn = (value: unknown) => value as ReturnType<typeof vi.fn>;
const teacher = { id: "teacher", role: "teacher" };
const now = new Date("2026-12-22T04:00:00Z");
let submission: Record<string, unknown>;
let job: AsyncJob;

beforeEach(() => {
  vi.resetAllMocks();
  submission = { id: "sub", taskId: "task", taskInstanceId: "instance", taskType: "subjective", status: "grading", deletedAt: null,
    releasedAt: null, releaseSuppressedAt: null, reviewReason: null, updatedAt: new Date(now.getTime() - 20 * 60_000) };
  job = { id: "job", type: "submission_grade", status: "running", attempts: 3, maxAttempts: 3, entityType: "Submission", entityId: "sub",
    input: null, createdBy: "student", progress: 20, error: null, result: null, createdAt: now, updatedAt: now, completedAt: null,
    startedAt: new Date(now.getTime() - 20 * 60_000) };
  fn(prisma.$transaction).mockImplementation(async (callback: (tx: unknown) => unknown) => callback(prisma));
  fn(prisma.$queryRaw).mockResolvedValue([]);
  fn(prisma.submission.findUnique).mockImplementation(async () => ({ ...submission }));
  fn(prisma.submission.findMany).mockImplementation(async ({ where }) => (submission.status === where.status && !submission.deletedAt ? [{ id: "sub" }] : []));
  fn(prisma.submission.update).mockImplementation(async ({ where, data }) => {
    if (Object.entries(where).some(([key, value]) => key !== "id" && submission[key] !== value)) throw Object.assign(new Error("not found"), { code: "P2025" });
    return Object.assign(submission, data);
  });
  fn(prisma.asyncJob.findUnique).mockImplementation(async () => ({ ...job }));
  fn(prisma.asyncJob.findMany).mockImplementation(async ({ where }) => (where.status === job.status ? [{ ...job }] : []));
  fn(prisma.asyncJob.findFirst).mockImplementation(async ({ where }) => (where.status.in.includes(job.status) ? { id: job.id } : null));
  fn(prisma.asyncJob.updateMany).mockImplementation(async ({ where, data }) => {
    if (where.status !== job.status || (where.attempts != null && where.attempts !== job.attempts)) return { count: 0 };
    const { attempts, ...rest } = data;
    Object.assign(job, rest);
    if (attempts) job.attempts += attempts.increment;
    return { count: 1 };
  });
});

describe("批改没人在做了，提交不能一直停在「批改中」", () => {
  it("最后一次批改时进程断掉：清扫把提交标成失败，老师页才有「重新批改」", async () => {
    const result = await sweepStuckJobs({ now });
    expect(job.status).toBe("failed");
    expect(submission.status).toBe("failed");
    expect(result.markedFailed).toBe(1);
  });

  it("最后一次失败、失败状态又没写进去：任务结束时补上", async () => {
    Object.assign(job, { status: "queued", attempts: 2, startedAt: null });
    fn(gradeSubmission).mockRejectedValue(new Error("AI_TIMEOUT")); // 写失败反馈那一步出错时，提交仍是「批改中」
    await runAsyncJob("job");
    expect(job).toMatchObject({ status: "failed", attempts: 3 });
    expect(submission.status).toBe("failed");
  });

  it("以前就卡住的（任务早已失败）也会被清扫出来", async () => {
    job.status = "failed";
    expect((await sweepStuckJobs({ now })).abandoned).toBe(1);
    expect(submission.status).toBe("failed");
    expect(fn(prisma.submission.findMany).mock.calls[0][0].where.updatedAt.lt).toEqual(new Date(now.getTime() - 10 * 60_000));
  });

  it("还会自动重批、老师已重新批改或已评分、已删掉的都不动", async () => {
    Object.assign(job, { status: "queued", attempts: 0, startedAt: null });
    fn(gradeSubmission).mockRejectedValueOnce(new Error("AI_TIMEOUT"));
    await runAsyncJob("job");
    expect(job.status).toBe("queued");
    expect(submission.status).toBe("grading");

    for (const change of [{ status: "graded" }, { status: "grading", deletedAt: now }]) {
      Object.assign(submission, { deletedAt: null }, change);
      Object.assign(job, { status: "running", attempts: 3, startedAt: new Date(now.getTime() - 20 * 60_000) });
      await sweepStuckJobs({ now });
      expect(submission.status).toBe(change.status);
    }
  });

  it("批了很久但任务还在跑、或排着队等重批的，清扫不动", async () => {
    for (const live of [{ status: "running", startedAt: new Date(now.getTime() - 60_000) }, { status: "queued", startedAt: null }]) {
      Object.assign(submission, { status: "grading" });
      Object.assign(job, live, { attempts: 1, createdAt: now });
      fn(gradeSubmission).mockImplementation(async () => ({}));
      expect((await sweepStuckJobs({ now })).abandoned).toBe(0);
      expect(submission.status).toBe("grading");
    }
  });

  it("批改途中任务已被取消（老师评过分又撤回）：迟到的失败不改提交", async () => {
    Object.assign(job, { status: "queued", attempts: 2, startedAt: null });
    fn(gradeSubmission).mockImplementation(async () => {
      job.status = "canceled"; submission.status = "submitted";
      throw new Error("AI_TIMEOUT");
    });
    await runAsyncJob("job");
    expect(submission.status).toBe("submitted");
  });

  it("有一份写不进去，不耽误其他排队的重批", async () => {
    Object.assign(job, { status: "queued", attempts: 1, startedAt: null, createdAt: new Date(now.getTime() - 20 * 60_000) });
    fn(prisma.asyncJob.findFirst).mockRejectedValue(new Error("Transaction already closed"));
    fn(gradeSubmission).mockImplementation(async () => ({}));
    expect(await sweepStuckJobs({ now })).toMatchObject({ abandoned: 0, triggered: 1, succeeded: 1 });
  });

  it("老师撤销批改后等着手动评分的，不会被当成卡住", async () => {
    Object.assign(submission, { status: "submitted", releaseSuppressedAt: now });
    job.status = "succeeded";
    expect((await sweepStuckJobs({ now })).abandoned).toBe(0);
    expect(submission.status).toBe("submitted");
  });
});

describe("公布以老师最新的设置为准", () => {
  const graded = { status: "graded" as const, score: 8, maxScore: 10, releasedAt: now };

  it("AI 批改途中老师改成手动公布，或把时间推后：出分但不公布", async () => {
    for (const setting of [{ releaseMode: "manual", autoReleaseAt: null }, { releaseMode: "auto", autoReleaseAt: new Date(Date.now() + 86_400_000) }]) {
      Object.assign(submission, { status: "grading", releasedAt: null });
      fn(prisma.taskInstance.findUnique).mockResolvedValue(setting);
      await updateSubmissionGrade("sub", graded);
      expect(submission).toMatchObject({ status: "graded", releasedAt: null });
    }
    expect(notifyGradesReleased).not.toHaveBeenCalled();
  });

  it("设置没变：照样当场公布", async () => {
    fn(prisma.taskInstance.findUnique).mockResolvedValue({ releaseMode: "auto", autoReleaseAt: null });
    await updateSubmissionGrade("sub", graded);
    expect(submission.releasedAt).toBeInstanceOf(Date);
  });

  it("点公布的同时另一处撤销了批改：公布不成，不留下公布时间", async () => {
    Object.assign(submission, { status: "graded" });
    fn(prisma.submission.findUnique).mockImplementationOnce(async () => {
      const seen = { ...submission };
      submission.status = "submitted";
      return seen;
    });
    await expect(releaseSubmission("sub", teacher)).rejects.toThrow("SUBMISSION_STATUS_CHANGED");
    expect(submission.releasedAt).toBeNull();
  });

  it.each([["转为需复核", { reviewReason: "对话里有 1 处与系统记录不符" }], ["被删掉", { deletedAt: now }]])("点公布的同时提交%s：公布不成", async (_name, change) => {
    Object.assign(submission, { status: "graded" });
    fn(prisma.submission.findUnique).mockImplementationOnce(async () => {
      const seen = { ...submission };
      Object.assign(submission, change);
      return seen;
    });
    await expect(releaseSubmission("sub", teacher)).rejects.toThrow("SUBMISSION_STATUS_CHANGED");
    expect(submission.releasedAt).toBeNull();
  });
});

describe("恢复、重新交卷和重试", () => {
  it("提交没被删时点恢复：不影响正在进行的批改", async () => {
    await restoreSubmission("sub", teacher);
    expect(submission.status).toBe("grading");
    expect(prisma.submission.update).not.toHaveBeenCalled();
  });

  it("批改途中被删的，恢复后是失败，可以重新批改", async () => {
    submission.deletedAt = now;
    await restoreSubmission("sub", teacher);
    expect(submission).toMatchObject({ status: "failed", deletedAt: null });
  });

  it("老师删掉的自适应作答再交一次：不能回「已提交」", async () => {
    fn(prisma.taskInstance.findUnique).mockResolvedValue({ id: "instance", taskId: "task", taskType: "quiz", status: "published", classId: "class",
      contentVersion: 1, attemptsAllowed: null, groupIds: [], course: null, taskSnapshot: null,
      task: { taskName: "测验", taskType: "quiz", quizConfig: { mode: "adaptive" }, quizQuestions: [] } });
    fn(prisma.user.findUnique).mockResolvedValue({ role: "student", classId: "class" });
    fn(prisma.quizAttempt.findUnique).mockResolvedValue({ id: "attempt", studentId: "student", taskInstanceId: "instance", submission: { id: "sub", deletedAt: now } });
    await expect(createSubmission("student", { taskType: "quiz", taskId: "task", taskInstanceId: "instance", attemptId: "attempt", answers: [] }))
      .rejects.toThrow("SUBMISSION_REQUEST_CONFLICT");
  });

  it("批改任务不能从通用的重试接口重跑：老师撤销过的分数不会被学生要回来", async () => {
    job.status = "succeeded"; job.attempts = 1;
    await expect(retryAsyncJob("job", { id: "student", role: "student" })).rejects.toThrow("FORBIDDEN");
    expect(job.status).toBe("succeeded");
  });
});

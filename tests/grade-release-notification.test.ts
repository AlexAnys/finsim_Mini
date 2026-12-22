import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db/prisma", () => ({ prisma: {
  $queryRaw: vi.fn(), $transaction: vi.fn(),
  submission: { findUnique: vi.fn(), update: vi.fn() },
  subjectiveSubmission: { update: vi.fn() }, taskInstance: { findUnique: vi.fn() },
} }));
vi.mock("@/lib/services/async-job.service", () => ({ scheduleAsyncJob: vi.fn() }));
vi.mock("@/lib/services/insight-invalidation", () => ({ invalidateSubmissionInsights: vi.fn(async () => {}) }));
vi.mock("@/lib/services/notification.service", () => ({ notifyGradesReleased: vi.fn(async () => 1) }));
import { prisma } from "@/lib/db/prisma";
import { notifyGradesReleased } from "@/lib/services/notification.service";
import { updateSubmissionGrade } from "@/lib/services/submission.service";

// Audit 1-1 (Codex review on #53): grades released at grading time (automatic release, time already reached) never go
// through the release service, so the shared grade writer notifies the student once the write has committed.
const fn = (value: unknown) => value as ReturnType<typeof vi.fn>;
const row = (over: Record<string, unknown>) => ({ id: "sub", taskId: "t", taskInstanceId: "i", taskType: "subjective", status: "graded", deletedAt: null, releasedAt: null, releaseSuppressedAt: null, ...over });

beforeEach(() => {
  vi.resetAllMocks();
  fn(prisma.$transaction).mockImplementation(async (callback: (tx: unknown) => unknown) => callback(prisma));
  fn(prisma.$queryRaw).mockResolvedValue([]);
  fn(prisma.taskInstance.findUnique).mockResolvedValue({ releaseMode: "auto", autoReleaseAt: null });
});

describe("updateSubmissionGrade notifies a grade that becomes visible", () => {
  it("notifies when grading releases the grade immediately", async () => {
    const now = new Date();
    fn(prisma.submission.findUnique).mockResolvedValue(row({ status: "grading" }));
    fn(prisma.submission.update).mockResolvedValue(row({ releasedAt: now }));
    await updateSubmissionGrade("sub", { status: "graded", score: 8, maxScore: 10, releasedAt: now });
    expect(notifyGradesReleased).toHaveBeenCalledWith(["sub"]);
  });

  it("stays quiet when the grade waits for the teacher, was already visible, or the teacher pulled it back", async () => {
    const now = new Date();
    fn(prisma.submission.findUnique).mockResolvedValue(row({ status: "grading" }));
    fn(prisma.submission.update).mockResolvedValue(row({}));
    await updateSubmissionGrade("sub", { status: "graded", score: 8, maxScore: 10 });

    fn(prisma.submission.findUnique).mockResolvedValue(row({ releasedAt: new Date(now.getTime() - 60_000) }));
    fn(prisma.submission.update).mockResolvedValue(row({ releasedAt: now }));
    await updateSubmissionGrade("sub", { status: "graded", score: 9, maxScore: 10, releasedAt: now });

    fn(prisma.submission.findUnique).mockResolvedValue(row({ status: "grading", releaseSuppressedAt: now }));
    fn(prisma.submission.update).mockResolvedValue(row({ releaseSuppressedAt: now }));
    await updateSubmissionGrade("sub", { status: "graded", score: 9, maxScore: 10, releasedAt: now });

    expect(notifyGradesReleased).not.toHaveBeenCalled();
  });

  it("does not notify when the write fails", async () => {
    fn(prisma.submission.findUnique).mockResolvedValue(null);
    await expect(updateSubmissionGrade("sub", { status: "graded", score: 8, releasedAt: new Date() })).rejects.toThrow("SUBMISSION_NOT_FOUND");
    expect(notifyGradesReleased).not.toHaveBeenCalled();
  });
});

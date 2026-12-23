import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/db/prisma", () => ({ prisma: {
  taskInstance: { findUnique: vi.fn() }, submission: { findFirst: vi.fn() },
} }));
vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/services/submission.service", () => ({
  createSubmission: vi.fn(), getSubmissions: vi.fn(), stripSubmissionForStudent: (value: unknown) => value, deriveAnalysisStatus: vi.fn(),
}));
import { prisma } from "@/lib/db/prisma";
import { requireAuth, requireRole } from "@/lib/auth/guards";
import { createSubmission, getSubmissions } from "@/lib/services/submission.service";
import { GET, POST } from "@/app/api/submissions/route";

const instance = { id: "instance", classId: "class", courseId: "course", createdBy: "teacher", status: "published", course: { deletedAt: null } };
const get = () => GET(new NextRequest("http://localhost/api/submissions?taskInstanceId=instance"));

beforeEach(() => {
  vi.resetAllMocks();
  const signedIn = { session: { user: { id: "student", role: "student", classId: "class" }, expires: "future" }, error: null };
  vi.mocked(requireAuth).mockResolvedValue(signedIn);
  vi.mocked(requireRole).mockResolvedValue(signedIn);
  vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue(instance as never);
  vi.mocked(getSubmissions).mockResolvedValue({ items: [{ id: "own-submission" }], total: 1, page: 1, pageSize: 20 } as never);
});

describe("student submission list with explicit instance", () => {
  it("rejects archived course access before returning submission content", async () => {
    vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({ ...instance, course: { deletedAt: new Date() } } as never);
    expect((await get()).status).toBe(403);
    expect(getSubmissions).not.toHaveBeenCalled();
  });
  it("rejects a prior class after reassignment", async () => {
    vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({ ...instance, classId: "previous-class" } as never);
    expect((await get()).status).toBe(403);
    expect(getSubmissions).not.toHaveBeenCalled();
  });
  it("keeps published and closed own-submission review available", async () => {
    expect((await get()).status).toBe(200);
    vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({ ...instance, status: "closed" } as never);
    vi.mocked(prisma.submission.findFirst).mockResolvedValue({ id: "own-submission" } as never);
    expect((await get()).status).toBe(200);
    expect(prisma.submission.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { taskInstanceId: "instance", studentId: "student", deletedAt: null } }));
  });
  it("rejects closed instances without an own submission and draft instances", async () => {
    vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({ ...instance, status: "closed" } as never);
    vi.mocked(prisma.submission.findFirst).mockResolvedValue(null);
    expect((await get()).status).toBe(403);
    vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({ ...instance, status: "draft" } as never);
    expect((await get()).status).toBe(403);
    expect(getSubmissions).not.toHaveBeenCalled();
  });
});

describe("student hand-in receipt", () => {
  it("resending an answer whose grading failed never shows the student how the grading went", async () => {
    vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({ ...instance, taskId: "11111111-1111-4111-8111-111111111111", taskType: "subjective" } as never);
    vi.mocked(createSubmission).mockResolvedValue({ id: "own-submission", gradingJob: { id: "job", status: "failed", error: "STUCK_TIMEOUT_GAVE_UP", result: { score: 1 } } } as never);
    const body = { taskType: "subjective", taskId: "11111111-1111-4111-8111-111111111111", taskInstanceId: "22222222-2222-4222-8222-222222222222", requestId: "33333333-3333-4333-8333-333333333333", textAnswer: "答案" };
    const response = await POST(new NextRequest("http://localhost/api/submissions", { method: "POST", body: JSON.stringify(body) }));
    expect(response.status).toBe(201);
    const text = await response.text();
    expect(JSON.parse(text).data.gradingJob).toBeNull();
    expect(text).not.toMatch(/failed|STUCK_TIMEOUT/);
  });
  it("a student cannot find out the grading state by filtering the list on it", async () => {
    vi.mocked(getSubmissions).mockResolvedValue({ items: [], total: 0 } as never);
    await GET(new NextRequest("http://localhost/api/submissions?status=failed"));
    expect(vi.mocked(getSubmissions).mock.calls.at(-1)![0]).toMatchObject({ studentId: "student", status: undefined });
  });
});

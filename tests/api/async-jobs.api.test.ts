/**
 * GET /api/async-jobs/[id]：批改任务只给老师和管理员看。
 * 无论批改失不失败，学生看到的都一样，都是交完了、等成绩公布（负责人 2026-12-18）。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fixtureUsers, mockAuthResult } from "../_fixtures/users";
import { buildGetRequest, makeRouteContext, readJson } from "../_fixtures/requests";

vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/services/async-job.service", () => ({ getAsyncJob: vi.fn() }));

import { requireAuth } from "@/lib/auth/guards";
import { getAsyncJob } from "@/lib/services/async-job.service";
import { GET } from "@/app/api/async-jobs/[id]/route";

const job = { id: "job-1", type: "submission_grade", status: "queued", progress: 0, attempts: 1, maxAttempts: 3,
  error: "AI_TIMEOUT", result: { submissionId: "sub-1", score: "8" } };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAsyncJob).mockResolvedValue(job as never);
});

describe("GET /api/async-jobs/[id]", () => {
  it.each(["queued", "running", "succeeded", "failed"])("student: a grading job that is %s cannot be read", async (status) => {
    vi.mocked(getAsyncJob).mockResolvedValue({ ...job, status } as never);
    vi.mocked(requireAuth).mockResolvedValue(mockAuthResult(fixtureUsers.studentA1) as never);
    const res = await GET(buildGetRequest("/api/async-jobs/job-1"), makeRouteContext({ id: "job-1" }));
    expect(res.status).toBe(403);
    expect(JSON.stringify(await readJson(res))).not.toMatch(/queued|running|succeeded|failed|AI_TIMEOUT/);
  });

  it("student: other jobs of their own still read as before", async () => {
    vi.mocked(requireAuth).mockResolvedValue(mockAuthResult(fixtureUsers.studentA1) as never);
    vi.mocked(getAsyncJob).mockResolvedValue({ ...job, type: "study_buddy_reply" } as never);
    const res = await GET(buildGetRequest("/api/async-jobs/job-1"), makeRouteContext({ id: "job-1" }));
    expect(res.status).toBe(200);
  });

  it("teacher: sees the error left between automatic re-grades", async () => {
    vi.mocked(requireAuth).mockResolvedValue(mockAuthResult(fixtureUsers.teacher1) as never);
    const res = await GET(buildGetRequest("/api/async-jobs/job-1"), makeRouteContext({ id: "job-1" }));
    const body = await readJson<{ success: boolean; data: Record<string, unknown> }>(res);
    expect(body.data).toMatchObject({ error: "AI_TIMEOUT" });
  });
});

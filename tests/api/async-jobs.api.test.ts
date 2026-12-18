/**
 * GET /api/async-jobs/[id]：学生看自己的批改任务时，只看到进度，不看到结果和出错原因。
 * 批改会自动重批（负责人 2026-12-18），重批之间留下的出错原因只给老师和管理员看。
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
  it("student: grading job shows progress only, no result and no error text", async () => {
    vi.mocked(requireAuth).mockResolvedValue(mockAuthResult(fixtureUsers.studentA1) as never);
    const res = await GET(buildGetRequest("/api/async-jobs/job-1"), makeRouteContext({ id: "job-1" }));
    const body = await readJson<{ success: boolean; data: Record<string, unknown> }>(res);
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({ id: "job-1", status: "queued", result: null, error: null });
  });

  it("teacher: sees the error left between automatic re-grades", async () => {
    vi.mocked(requireAuth).mockResolvedValue(mockAuthResult(fixtureUsers.teacher1) as never);
    const res = await GET(buildGetRequest("/api/async-jobs/job-1"), makeRouteContext({ id: "job-1" }));
    const body = await readJson<{ success: boolean; data: Record<string, unknown> }>(res);
    expect(body.data).toMatchObject({ error: "AI_TIMEOUT" });
  });
});

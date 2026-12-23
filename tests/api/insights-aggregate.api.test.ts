/**
 * POST /api/lms/task-instances/[id]/insights/aggregate
 * 每跑一次都花 AI 的钱：5 分钟内的直接用旧的，同一个任务不同时跑两次。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureUsers, mockAuthResult } from "../_fixtures/users";
import { buildJsonRequest } from "../_fixtures/requests";

vi.mock("@/lib/auth/guards", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/auth/resource-access", () => ({ assertTaskInstanceReadableTeacherOnly: vi.fn() }));
vi.mock("@/lib/services/insights.service", () => ({ aggregateInsights: vi.fn(), getCachedInsights: vi.fn() }));

const { requireRole } = await import("@/lib/auth/guards");
const { assertTaskInstanceReadableTeacherOnly } = await import("@/lib/auth/resource-access");
const { aggregateInsights, getCachedInsights } = await import("@/lib/services/insights.service");
const { POST } = await import("@/app/api/lms/task-instances/[id]/insights/aggregate/route");

const run = (body: unknown = {}, query = "", id = "i1") =>
  POST(buildJsonRequest(`/api/lms/task-instances/${id}/insights/aggregate${query}`, "POST", body), { params: Promise.resolve({ id }) });
const madeAgo = (minutes: number) =>
  vi.mocked(getCachedInsights).mockResolvedValue({ aggregatedAt: new Date(Date.now() - minutes * 60_000), reportId: "old" } as never);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.teacher1) as never);
  vi.mocked(getCachedInsights).mockResolvedValue(null);
  vi.mocked(aggregateInsights).mockResolvedValue({ reportId: "new" } as never);
});

describe("汇总全班共性问题", () => {
  it("4 分钟前刚跑过：直接给旧的，不再花钱", async () => {
    madeAgo(4);
    expect((await (await run()).json()).data).toMatchObject({ cached: true, reportId: "old" });
    expect(aggregateInsights).not.toHaveBeenCalled();
  });

  it("超过 5 分钟、从没跑过、老师点了重跑：都真的跑一次", async () => {
    madeAgo(6);
    expect((await (await run()).json()).data).toMatchObject({ cached: false, reportId: "new" });
    madeAgo(1);
    await run({ force: true });
    await run({}, "?force=true");
    vi.mocked(getCachedInsights).mockResolvedValue(null);
    await run();
    expect(aggregateInsights).toHaveBeenCalledTimes(4);
  });

  it("正在跑的时候再点：429，不会跑两份；别的任务不受影响；跑完或跑失败都能再点", async () => {
    let finish!: (value: unknown) => void;
    vi.mocked(aggregateInsights).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }) as never);
    const first = run();
    await vi.waitFor(() => expect(aggregateInsights).toHaveBeenCalledTimes(1));
    const second = await run();
    expect(second.status).toBe(429);
    expect((await second.json()).error.code).toBe("AGGREGATE_IN_PROGRESS");
    expect((await run({}, "", "i2")).status).toBe(200);
    finish({ reportId: "new" });
    expect((await first).status).toBe(200);

    vi.mocked(aggregateInsights).mockRejectedValueOnce(new Error("AI_TIMEOUT"));
    expect((await run()).ok).toBe(false);
    expect((await run()).status).toBe(200);
  });

  it("不是自己能看的任务：不跑", async () => {
    vi.mocked(assertTaskInstanceReadableTeacherOnly).mockRejectedValueOnce(new Error("FORBIDDEN"));
    expect((await run()).status).toBe(403);
    expect(aggregateInsights).not.toHaveBeenCalled();
  });
});

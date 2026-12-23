import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
vi.mock("@/lib/auth/guards", () => ({ requireRole: vi.fn(async () => ({ error: null, session: { user: { id: "t", role: "teacher" } } })) }));
vi.mock("@/lib/auth/course-access", () => ({ assertCourseAccess: vi.fn(async () => {}) }));
vi.mock("@/lib/services/scope-drilldown.service", () => ({
  getMissingStudents: vi.fn(async () => []), getScoreBinStudents: vi.fn(), getLowScorers: vi.fn(), getPendingReleaseList: vi.fn(), getRiskChapters: vi.fn(), getRiskStudents: vi.fn(),
}));
import { GET } from "@/app/api/lms/analytics-v2/drilldown/route";
import { getMissingStudents } from "@/lib/services/scope-drilldown.service";

const open = (query: string) => GET(new NextRequest(`http://test/api/lms/analytics-v2/drilldown?courseId=c&kind=completion_rate${query}`));
beforeEach(() => vi.clearAllMocks());

// 页面上选了「近 7 天」，点开的名单以前仍按整个学期列，人数和卡片对不上。
describe("数据洞察点开的名单", () => {
  it("跟着页面选的时间范围走；没选就是整个学期", async () => {
    await open("&range=7d");
    expect(getMissingStudents).toHaveBeenLastCalledWith(expect.objectContaining({ courseId: "c", range: "7d" }));
    await open("");
    expect(getMissingStudents).toHaveBeenLastCalledWith(expect.objectContaining({ range: undefined }));
  });
  it("看不懂的范围报错，不当成整个学期", async () => {
    expect((await open("&range=year")).status).toBe(400);
    expect(getMissingStudents).not.toHaveBeenCalled();
  });
});

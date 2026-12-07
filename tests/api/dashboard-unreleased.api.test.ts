/**
 * GET /api/lms/dashboard/unreleased（体检 D7：仪表盘「需审核」里的待公布成绩）
 * 200 老师只拿到自己能管的 / 401 未登录 / 403 学生。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fixtureUsers, mockAuthResult, mockAuthError } from "../_fixtures/users";

vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/services/dashboard.service", () => ({ getUnreleasedGrades: vi.fn() }));

import { requireRole } from "@/lib/auth/guards";
import { getUnreleasedGrades } from "@/lib/services/dashboard.service";
import { GET } from "@/app/api/lms/dashboard/unreleased/route";

const mk = (fn: unknown) => fn as ReturnType<typeof vi.fn>;

beforeEach(() => vi.clearAllMocks());

describe("GET /api/lms/dashboard/unreleased", () => {
  it("200: returns the caller's own unreleased grades", async () => {
    mk(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.teacher1));
    mk(getUnreleasedGrades).mockResolvedValue({ total: 0, listed: 0, groups: [] });
    const res = await GET();
    expect(res.status).toBe(200);
    expect(getUnreleasedGrades).toHaveBeenCalledWith(fixtureUsers.teacher1.id);
    expect(requireRole).toHaveBeenCalledWith(["teacher", "admin"]);
  });

  it("401: 未登录", async () => {
    mk(requireRole).mockResolvedValue(mockAuthError(401, "UNAUTHORIZED", "未登录"));
    expect((await GET()).status).toBe(401);
    expect(getUnreleasedGrades).not.toHaveBeenCalled();
  });

  it("403: 学生不能看", async () => {
    mk(requireRole).mockResolvedValue(mockAuthError(403, "FORBIDDEN", "权限不足"));
    expect((await GET()).status).toBe(403);
    expect(getUnreleasedGrades).not.toHaveBeenCalled();
  });
});

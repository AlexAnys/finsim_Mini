/**
 * 站内通知路由三角（体检 1-1 / 1-2）：
 *   GET  /api/notifications
 *   POST /api/notifications/read
 *   POST /api/lms/task-instances/[id]/remind
 * 每路由：200 / 401 未登录 / 403（学生催交被拒、别的老师催交被 service 拒）。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fixtureUsers, mockAuthResult, mockAuthError } from "../_fixtures/users";
import { buildJsonRequest, makeRouteContext } from "../_fixtures/requests";

vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/services/notification.service", () => ({
  listNotifications: vi.fn(),
  markNotificationsRead: vi.fn(),
  remindMissingStudents: vi.fn(),
}));

import { requireAuth, requireRole } from "@/lib/auth/guards";
import { listNotifications, markNotificationsRead, remindMissingStudents } from "@/lib/services/notification.service";
import { GET as listGET } from "@/app/api/notifications/route";
import { POST as readPOST } from "@/app/api/notifications/read/route";
import { POST as remindPOST } from "@/app/api/lms/task-instances/[id]/remind/route";

const mk = (fn: unknown) => fn as ReturnType<typeof vi.fn>;
const INST_ID = "33333333-3333-4333-8333-333333333333";
const NOTE_ID = "44444444-4444-4444-8444-444444444444";

beforeEach(() => vi.clearAllMocks());

describe("GET /api/notifications", () => {
  it("200: lists only the caller's own notifications", async () => {
    mk(requireAuth).mockResolvedValue(mockAuthResult(fixtureUsers.studentA1));
    mk(listNotifications).mockResolvedValue({ items: [], unread: 0 });
    const res = await listGET();
    expect(res.status).toBe(200);
    expect(listNotifications).toHaveBeenCalledWith(fixtureUsers.studentA1.id);
  });

  it("401: 未登录", async () => {
    mk(requireAuth).mockResolvedValue(mockAuthError(401, "UNAUTHORIZED", "未登录"));
    expect((await listGET()).status).toBe(401);
    expect(listNotifications).not.toHaveBeenCalled();
  });
});

describe("POST /api/notifications/read", () => {
  it("200: marks the caller's own notifications, all of them without ids", async () => {
    mk(requireAuth).mockResolvedValue(mockAuthResult(fixtureUsers.studentA1));
    mk(markNotificationsRead).mockResolvedValue({ updated: 1 });
    expect((await readPOST(buildJsonRequest("/api/notifications/read", "POST", { ids: [NOTE_ID] }))).status).toBe(200);
    expect(markNotificationsRead).toHaveBeenCalledWith(fixtureUsers.studentA1.id, [NOTE_ID]);
    expect((await readPOST(buildJsonRequest("/api/notifications/read", "POST", {}))).status).toBe(200);
    expect(markNotificationsRead).toHaveBeenLastCalledWith(fixtureUsers.studentA1.id, undefined);
  });

  it("400: ids must be ids", async () => {
    mk(requireAuth).mockResolvedValue(mockAuthResult(fixtureUsers.studentA1));
    expect((await readPOST(buildJsonRequest("/api/notifications/read", "POST", { ids: ["x"] }))).status).toBe(400);
  });

  it("401: 未登录", async () => {
    mk(requireAuth).mockResolvedValue(mockAuthError(401, "UNAUTHORIZED", "未登录"));
    expect((await readPOST(buildJsonRequest("/api/notifications/read", "POST", {}))).status).toBe(401);
  });
});

describe("POST /api/lms/task-instances/[id]/remind", () => {
  const call = () => remindPOST(buildJsonRequest(`/api/lms/task-instances/${INST_ID}/remind`, "POST"), makeRouteContext({ id: INST_ID }));

  it("200: teacher reminds students who have not handed in", async () => {
    mk(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.teacher1));
    mk(remindMissingStudents).mockResolvedValue({ reminded: 2, skippedRecent: 0, missing: 2 });
    const res = await call();
    expect(res.status).toBe(200);
    expect(remindMissingStudents).toHaveBeenCalledWith(INST_ID, { id: fixtureUsers.teacher1.id, role: fixtureUsers.teacher1.role });
  });

  it("401: 未登录", async () => {
    mk(requireRole).mockResolvedValue(mockAuthError(401, "UNAUTHORIZED", "未登录"));
    expect((await call()).status).toBe(401);
  });

  it("403: a student cannot remind; another teacher is refused by the service", async () => {
    mk(requireRole).mockResolvedValue(mockAuthError(403, "FORBIDDEN", "无权限"));
    expect((await call()).status).toBe(403);
    mk(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.teacher2));
    mk(remindMissingStudents).mockRejectedValue(new Error("FORBIDDEN"));
    expect((await call()).status).toBe(403);
  });
});

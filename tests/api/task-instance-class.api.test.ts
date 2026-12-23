/** POST /api/lms/task-instances · 任务只能布置给这门课里的班；不挂课程时只能布置给自己能管的班 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureUsers, mockAuthResult } from "../_fixtures/users";
import { buildJsonRequest } from "../_fixtures/requests";

vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/auth/resource-access", () => ({ assertTaskReadable: vi.fn(), assertClassAccessForTeacher: vi.fn() }));
vi.mock("@/lib/auth/course-access", () => ({ assertCourseAccess: vi.fn(), assertCourseNotArchived: vi.fn(), assertCourseAccessForStudent: vi.fn() }));
vi.mock("@/lib/services/task-instance.service", () => ({ createTaskInstance: vi.fn(), getTaskInstances: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { course: { findUnique: vi.fn() } } }));

const { requireRole } = await import("@/lib/auth/guards");
const { assertClassAccessForTeacher } = await import("@/lib/auth/resource-access");
const { createTaskInstance } = await import("@/lib/services/task-instance.service");
const { prisma } = await import("@/lib/db/prisma");
const { POST } = await import("@/app/api/lms/task-instances/route");

const id = (n: number) => `${n}0000000-0000-4000-8000-000000000000`;
const [TASK, COURSE, MAIN, EXTRA, OTHER] = [1, 2, 3, 4, 5].map(id);
const post = (classId: string, courseId?: string) =>
  POST(buildJsonRequest("/api/lms/task-instances", "POST", { title: "作业", taskId: TASK, taskType: "quiz", classId, courseId, dueAt: "2027-01-01T00:00:00Z" }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireRole).mockResolvedValue(mockAuthResult(fixtureUsers.teacher1) as never);
  vi.mocked(prisma.course.findUnique).mockResolvedValue({ classId: MAIN, classes: [{ classId: EXTRA }] } as never);
  vi.mocked(createTaskInstance).mockResolvedValue({ id: "new" } as never);
});

describe("布置任务时选的班", () => {
  it("课程的主班和加进来的班都可以", async () => {
    expect((await post(MAIN, COURSE)).status).toBe(201);
    expect((await post(EXTRA, COURSE)).status).toBe(201);
  });

  it("不在这门课里的班：不收，不创建", async () => {
    const response = await post(OTHER, COURSE);
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("CLASS_COURSE_MISMATCH");
    expect(createTaskInstance).not.toHaveBeenCalled();
  });

  it("不挂课程：先确认是自己能管的班，不是就不创建", async () => {
    vi.mocked(assertClassAccessForTeacher).mockRejectedValueOnce(new Error("FORBIDDEN"));
    expect((await post(OTHER)).status).toBe(403);
    expect(createTaskInstance).not.toHaveBeenCalled();
    expect(assertClassAccessForTeacher).toHaveBeenCalledWith(OTHER, expect.objectContaining({ id: fixtureUsers.teacher1.id }));
    expect((await post(MAIN)).status).toBe(201);
  });
});

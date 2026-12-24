/** POST /api/lms/task-instances · 任务只能布置给这门课里的班，挂在这门课的章节下 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureUsers, mockAuthResult } from "../_fixtures/users";
import { buildJsonRequest } from "../_fixtures/requests";

vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/auth/resource-access", () => ({ assertTaskReadable: vi.fn(), assertTaskInstanceWritable: vi.fn() }));
vi.mock("@/lib/auth/course-access", () => ({ assertCourseAccess: vi.fn(), assertCourseNotArchived: vi.fn(), assertCourseAccessForStudent: vi.fn() }));
vi.mock("@/lib/services/task-instance.service", () => ({ createTaskInstance: vi.fn(), getTaskInstances: vi.fn() }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { course: { findUnique: vi.fn() }, chapter: { findUnique: vi.fn() }, section: { findUnique: vi.fn() } } }));

const { requireRole } = await import("@/lib/auth/guards");
const { createTaskInstance } = await import("@/lib/services/task-instance.service");
const { prisma } = await import("@/lib/db/prisma");
const { POST } = await import("@/app/api/lms/task-instances/route");

const id = (n: number) => `${n}0000000-0000-4000-8000-000000000000`;
const [TASK, COURSE, MAIN, EXTRA, OTHER, CHAPTER, SECTION] = [1, 2, 3, 4, 5, 6, 7].map(id);
const post = (classId: string, courseId?: string, place = {}) =>
  POST(buildJsonRequest("/api/lms/task-instances", "POST", { title: "作业", taskId: TASK, taskType: "quiz", classId, courseId, ...place, dueAt: "2027-01-01T00:00:00Z" }));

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

  it("没说是哪门课：不收", async () => {
    expect((await post(MAIN)).status).toBe(400);
    expect(createTaskInstance).not.toHaveBeenCalled();
  });

  it("章节、小节是别的课的：不收；是这门课的可以", async () => {
    vi.mocked(prisma.chapter.findUnique).mockResolvedValue({ courseId: OTHER } as never);
    expect((await post(MAIN, COURSE, { chapterId: CHAPTER })).status).toBe(400);
    vi.mocked(prisma.section.findUnique).mockResolvedValue({ courseId: OTHER, chapterId: CHAPTER } as never);
    expect((await post(MAIN, COURSE, { sectionId: SECTION })).status).toBe(400);
    expect(createTaskInstance).not.toHaveBeenCalled();
    vi.mocked(prisma.chapter.findUnique).mockResolvedValue({ courseId: COURSE } as never);
    expect((await post(MAIN, COURSE, { chapterId: CHAPTER })).status).toBe(201);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    taskInstance: { findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
    submission: { count: vi.fn() },
    course: { findUnique: vi.fn() },
    courseTeacher: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn() }));

import { prisma } from "@/lib/db/prisma";
import { logAuditEvent } from "@/lib/services/audit.service";
import { closeTaskInstance, deleteTaskInstance, updateTaskInstance } from "@/lib/services/task-instance.service";

const fn = (f: unknown) => f as ReturnType<typeof vi.fn>;
/** 协作老师 helper 在负责人 lead 的课里发的任务 */
const instance = { id: "i1", createdBy: "helper", courseId: "c1", title: "周测", status: "published", publishAt: null };

beforeEach(() => {
  vi.clearAllMocks();
  fn(prisma.taskInstance.findUnique).mockResolvedValue(instance);
  fn(prisma.taskInstance.update).mockResolvedValue(instance);
  fn(prisma.taskInstance.delete).mockResolvedValue(instance);
  fn(prisma.submission.count).mockResolvedValue(0);
  fn(prisma.course.findUnique).mockResolvedValue({ createdBy: "lead" });
  fn(prisma.courseTeacher.findUnique).mockImplementation(async ({ where }) => (where.courseId_teacherId.teacherId === "helper" ? { id: "ct" } : null));
});

/** 负责人管协作老师发的任务，以前被记成「协作老师」；协作老师管自己发的，被记成「负责人」 */
describe("改、关、删任务时，操作记录写的是这个人在这门课里的身份", () => {
  const actions: Array<[string, (userId: string, role: string) => Promise<unknown>]> = [
    ["改设置", (id, role) => updateTaskInstance("i1", id, { title: "周测（改）" }, role)],
    ["关闭", (id, role) => closeTaskInstance("i1", id, role)],
    ["删除", (id, role) => {
      fn(prisma.taskInstance.findUnique).mockResolvedValue({ ...instance, status: "closed" });
      return deleteTaskInstance("i1", id, role);
    }],
  ];
  for (const [name, act] of actions) {
    it.each([["lead", "teacher", "owner"], ["helper", "teacher", "collaborator"], ["boss", "admin", "admin"]])(`${name}：%s（%s）记成 %s`, async (userId, role, recorded) => {
      await act(userId, role);
      expect(fn(logAuditEvent).mock.calls.map(([event]) => [event.actorId, event.actorRole])).toEqual([[userId, recorded]]);
    });
  }
});

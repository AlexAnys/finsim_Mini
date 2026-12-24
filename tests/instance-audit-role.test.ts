import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    taskInstance: { findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
    submission: { updateMany: vi.fn(), count: vi.fn() },
    $transaction: vi.fn(async (steps: Promise<unknown>[]) => Promise.all(steps)),
    course: { findUnique: vi.fn() },
    courseTeacher: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn() }));
vi.mock("@/lib/services/task-version", () => ({ loadInstanceGradingTask: vi.fn(async () => ({ taskType: "subjective", subjectiveConfig: { prompt: "分析题" }, scoringCriteria: [{ name: "论证", maxPoints: 10 }] })), freezeTask: vi.fn() }));

import { prisma } from "@/lib/db/prisma";
import { logAuditEvent } from "@/lib/services/audit.service";
import { closeTaskInstance, deleteTaskInstance, reopenTaskInstance, updateTaskInstance, updateTaskInstanceSnapshot } from "@/lib/services/task-instance.service";

const fn = (f: unknown) => f as ReturnType<typeof vi.fn>;
/** 协作老师 helper 在负责人 lead 的课里发的任务 */
const instance = { id: "i1", createdBy: "helper", courseId: "c1", title: "周测", taskType: "quiz", taskSnapshot: { id: "t1", taskType: "quiz" }, status: "published", publishAt: null };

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
const status = (value: string) => fn(prisma.taskInstance.findUnique).mockResolvedValue({ ...instance, status: value });
const actions: Array<[string, (userId: string, role: string) => Promise<unknown>]> = [
  ["改设置", (id, role) => updateTaskInstance("i1", id, { title: "周测（改）" }, role)],
  ["改题面", (id, role) => { status("draft"); return updateTaskInstanceSnapshot("i1", id, { taskType: "quiz", quizConfig: { timeLimitMinutes: 20 } }, role); }],
  ["关闭", (id, role) => closeTaskInstance("i1", id, role)],
  ["重新开放", (id, role) => { status("closed"); return reopenTaskInstance("i1", id, role); }],
  ["删除", (id, role) => { status("closed"); return deleteTaskInstance("i1", id, role); }],
];

describe("改、关、开、删任务时，操作记录写的是这个人在这门课里的身份", () => {
  for (const [name, act] of actions) {
    it.each([["lead", "teacher", "owner"], ["helper", "teacher", "collaborator"], ["boss", "admin", "admin"]])(`${name}：%s（%s）记成 %s`, async (userId, role, recorded) => {
      await act(userId, role);
      expect(fn(logAuditEvent).mock.calls.map(([event]) => [event.actorId, event.actorRole])).toEqual([[userId, recorded]]);
    });
  }
});

it.each(actions)("%s：查身份时数据库断了，任务还没动，可以放心重试", async (_name, act) => {
  fn(prisma.course.findUnique).mockRejectedValue(new Error("DB_DOWN"));
  await expect(act("helper", "teacher")).rejects.toThrow("DB_DOWN");
  expect(prisma.taskInstance.update).not.toHaveBeenCalled();
  expect(prisma.taskInstance.delete).not.toHaveBeenCalled();
});

it("任务不属于任何课程：发布的人记成负责人，管理员记成管理员", async () => {
  fn(prisma.taskInstance.findUnique).mockResolvedValue({ ...instance, courseId: null });
  await closeTaskInstance("i1", "helper", "teacher");
  await closeTaskInstance("i1", "boss", "admin");
  expect(fn(logAuditEvent).mock.calls.map(([event]) => event.actorRole)).toEqual(["owner", "admin"]);
});

it("已经被移出这门课的老师关自己以前发的任务：照样能关，记录里写不在课里", async () => {
  fn(prisma.courseTeacher.findUnique).mockResolvedValue(null);
  await closeTaskInstance("i1", "helper", "teacher");
  expect(fn(logAuditEvent).mock.calls.map(([event]) => event.actorRole)).toEqual(["none"]);
});

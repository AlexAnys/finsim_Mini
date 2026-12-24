import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    notification: { createMany: vi.fn(), findMany: vi.fn(), count: vi.fn(), updateMany: vi.fn() },
    taskInstance: { findUnique: vi.fn() },
    submission: { findMany: vi.fn() },
    studentGroupMember: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/auth/resource-access", () => ({ assertTaskInstanceWritable: vi.fn() }));
vi.mock("@/lib/services/usage.service", () => ({ recordUsage: vi.fn() }));

import { prisma } from "@/lib/db/prisma";
import { assertTaskInstanceWritable } from "@/lib/auth/resource-access";
import { recordUsage } from "@/lib/services/usage.service";
import {
  assignedStudentIds,
  markNotificationsRead,
  notifyGradesReleased,
  notifyTaskPublished,
  remindMissingStudents,
} from "@/lib/services/notification.service";

const m = <T>(fn: T) => fn as unknown as ReturnType<typeof vi.fn>;
const created = () => m(prisma.notification.createMany).mock.calls[0]?.[0]?.data ?? [];
const instance = {
  id: "ti-1", title: "预算作业", taskType: "subjective", status: "published", classId: "c-1", groupIds: [] as string[],
  dueAt: new Date("2026-12-10T08:00:00Z"), publishAt: null as Date | null,
};

describe("notification.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m(prisma.notification.createMany).mockImplementation(async ({ data }: { data: unknown[] }) => ({ count: data.length }));
    m(prisma.notification.findMany).mockResolvedValue([]);
    m(prisma.user.findMany).mockResolvedValue([{ id: "s1" }, { id: "s2" }, { id: "s3" }]);
    m(prisma.taskInstance.findUnique).mockResolvedValue(instance);
  });

  it("assigned students: whole class, or only the chosen groups' members in this class", async () => {
    expect(await assignedStudentIds({ classId: "c-1", groupIds: [] })).toEqual(["s1", "s2", "s3"]);
    m(prisma.studentGroupMember.findMany).mockResolvedValue([{ studentId: "s2" }, { studentId: "s2" }]);
    expect(await assignedStudentIds({ classId: "c-1", groupIds: ["g1"] })).toEqual(["s2"]);
    expect(m(prisma.studentGroupMember.findMany).mock.calls[0][0].where).toEqual({
      groupId: { in: ["g1"] }, student: { classId: "c-1", role: "student" },
    });
  });

  it("new task: every assigned student gets one notification linking to the task", async () => {
    expect(await notifyTaskPublished("ti-1")).toBe(3);
    expect(created()[0]).toMatchObject({ userId: "s1", type: "task_published", title: "新任务：预算作业", href: "/tasks/ti-1" });
  });

  it("new task: nothing for a scheduled publish that is not visible yet, or a draft", async () => {
    m(prisma.taskInstance.findUnique).mockResolvedValueOnce({ ...instance, publishAt: new Date(Date.now() + 3600_000) });
    expect(await notifyTaskPublished("ti-1")).toBe(0);
    m(prisma.taskInstance.findUnique).mockResolvedValueOnce({ ...instance, status: "draft" });
    expect(await notifyTaskPublished("ti-1")).toBe(0);
    expect(prisma.notification.createMany).not.toHaveBeenCalled();
  });

  it("a failing notification write never breaks publishing or releasing", async () => {
    m(prisma.notification.createMany).mockRejectedValue(new Error("db down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(notifyTaskPublished("ti-1")).resolves.toBe(0);
    m(prisma.submission.findMany).mockResolvedValue([{ id: "sub-1", studentId: "s1", taskInstance: { title: "预算作业" }, task: null }]);
    await expect(notifyGradesReleased(["sub-1"])).resolves.toBe(0);
    spy.mockRestore();
  });

  it("released grade: one notification per released submission, opening it on the grades page", async () => {
    m(prisma.submission.findMany).mockResolvedValue([{ id: "sub-1", studentId: "s1", taskInstance: { title: "预算作业" }, task: null }]);
    expect(await notifyGradesReleased(["sub-1", "sub-2"])).toBe(1);
    expect(m(prisma.submission.findMany).mock.calls[0][0].where).toMatchObject({ releasedAt: { not: null }, deletedAt: null });
    expect(created()[0]).toMatchObject({ userId: "s1", type: "grade_released", href: "/grades?focus=sub-1" });
  });

  it("remind: checks the teacher may manage the task, then reminds only students who have not handed in", async () => {
    m(prisma.submission.findMany).mockResolvedValue([{ studentId: "s1" }]);
    const out = await remindMissingStudents("ti-1", { id: "t1", role: "teacher" });
    expect(assertTaskInstanceWritable).toHaveBeenCalledWith("ti-1", { id: "t1", role: "teacher" });
    expect(out).toEqual({ reminded: 2, skippedRecent: 0, missing: 2 });
    expect(created().map((n: { userId: string }) => n.userId)).toEqual(["s2", "s3"]);
    // 功能目录：记一次「催交」，只记谁催的，不记催了谁
    expect(recordUsage).toHaveBeenCalledWith({ feature: "remind", action: "send", userId: "t1", role: "teacher" });
  });

  it("remind: skips students reminded about the same task in the last 10 minutes", async () => {
    m(prisma.submission.findMany).mockResolvedValue([]);
    m(prisma.notification.findMany).mockResolvedValue([{ userId: "s2" }]);
    expect(await remindMissingStudents("ti-1", { id: "t1", role: "teacher" })).toEqual({ reminded: 2, skippedRecent: 1, missing: 3 });
    const where = m(prisma.notification.findMany).mock.calls[0][0].where;
    expect(where.type).toBe("remind");
    expect(Date.now() - where.createdAt.gte.getTime()).toBeLessThanOrEqual(10 * 60_000 + 1000);
  });

  it("remind: within the 10 minutes, a moved deadline is sent again and an unchanged one is not", async () => {
    m(prisma.submission.findMany).mockResolvedValue([]);
    const sent: { userId: string; body: string }[] = [];
    m(prisma.notification.createMany).mockImplementation(async ({ data }: { data: typeof sent }) => ({ count: sent.push(...data) && data.length }));
    m(prisma.notification.findMany).mockImplementation(async ({ where }: { where: { body: string } }) => sent.filter((n) => n.body === where.body));
    const remind = () => remindMissingStudents("ti-1", { id: "t1", role: "teacher" });
    expect((await remind()).reminded).toBe(3);
    expect((await remind()).reminded).toBe(0);
    m(prisma.taskInstance.findUnique).mockResolvedValue({ ...instance, dueAt: new Date(instance.dueAt.getTime() - 86400_000) });
    expect((await remind()).reminded).toBe(3);
    expect(new Set(sent.slice(3).map((n) => n.body))).not.toContain(sent[0].body);
  });

  it("remind: refused when not allowed, and only for tasks still open", async () => {
    m(assertTaskInstanceWritable).mockRejectedValueOnce(new Error("FORBIDDEN"));
    await expect(remindMissingStudents("ti-1", { id: "t2", role: "teacher" })).rejects.toThrow("FORBIDDEN");
    m(prisma.taskInstance.findUnique).mockResolvedValueOnce({ ...instance, status: "closed" });
    await expect(remindMissingStudents("ti-1", { id: "t1", role: "teacher" })).rejects.toThrow("TASK_INSTANCE_NOT_REMINDABLE");
    expect(prisma.notification.createMany).not.toHaveBeenCalled();
    expect(recordUsage).not.toHaveBeenCalled();
  });

  it("mark read only touches the caller's own unread notifications", async () => {
    m(prisma.notification.updateMany).mockResolvedValue({ count: 1 });
    await markNotificationsRead("s1", ["n1"]);
    expect(m(prisma.notification.updateMany).mock.calls[0][0].where).toEqual({ userId: "s1", readAt: null, id: { in: ["n1"] } });
    await markNotificationsRead("s1");
    expect(m(prisma.notification.updateMany).mock.calls[1][0].where).toEqual({ userId: "s1", readAt: null });
  });
});

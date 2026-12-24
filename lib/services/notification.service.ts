import { prisma } from "@/lib/db/prisma";
import { assertTaskInstanceWritable } from "@/lib/auth/resource-access";
import { recordUsage } from "@/lib/services/usage.service";

/**
 * 站内通知（顶栏铃铛，体检 1-1 / D 决定「接上的」）：只管三件事——老师催交、成绩公布、新任务发布。
 * 只在站内显示，不发短信或邮件。写通知失败不能挡住主流程（公布成绩、发布任务），只记日志。
 */
export type NotificationType = "remind" | "grade_released" | "task_published";

export interface NewNotification {
  userId: string;
  type: NotificationType;
  title: string;
  body?: string | null;
  href?: string | null;
}

/** 同一任务、同一个截止时间，10 分钟内重复催交不再给同一个学生发 */
const REMIND_COOLDOWN_MS = 10 * 60 * 1000;

async function insertNotifications(rows: NewNotification[]): Promise<number> {
  if (rows.length === 0) return 0;
  const res = await prisma.notification.createMany({
    data: rows.map((r) => ({
      userId: r.userId,
      type: r.type,
      title: r.title.slice(0, 200),
      body: r.body ? r.body.slice(0, 500) : null,
      href: r.href ? r.href.slice(0, 500) : null,
    })),
  });
  return res.count;
}

/** 附带在别的操作后面发的通知：失败只记日志 */
export async function createNotifications(rows: NewNotification[]): Promise<number> {
  try {
    return await insertNotifications(rows);
  } catch (err) {
    console.error("[notification] 写入失败（不影响主流程）：", err);
    return 0;
  }
}

export async function listNotifications(userId: string, take = 20) {
  const [items, unread] = await Promise.all([
    prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take,
      select: { id: true, type: true, title: true, body: true, href: true, readAt: true, createdAt: true },
    }),
    prisma.notification.count({ where: { userId, readAt: null } }),
  ]);
  return { items, unread };
}

/** 只能标自己的通知；不传 ids 就是全部标为已读 */
export async function markNotificationsRead(userId: string, ids?: string[]) {
  const res = await prisma.notification.updateMany({
    where: { userId, readAt: null, ...(ids && { id: { in: ids } }) },
    data: { readAt: new Date() },
  });
  return { updated: res.count };
}

function studentTaskHref(instance: { id: string; taskType: string }) {
  return instance.taskType === "simulation" ? `/sim/${instance.id}` : `/tasks/${instance.id}`;
}

function formatDue(dueAt: Date) {
  return dueAt.toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** 任务指派到的学生：指定了分组就是这些分组里本班的学生，否则是全班 */
export async function assignedStudentIds(instance: { classId: string; groupIds: string[] }): Promise<string[]> {
  if (instance.groupIds.length > 0) {
    const members = await prisma.studentGroupMember.findMany({
      where: { groupId: { in: instance.groupIds }, student: { classId: instance.classId, role: "student" } },
      select: { studentId: true },
    });
    return Array.from(new Set(members.map((m) => m.studentId)));
  }
  const students = await prisma.user.findMany({
    where: { classId: instance.classId, role: "student" },
    select: { id: true },
  });
  return students.map((s) => s.id);
}

/** 任务发布后通知指派到的学生；定时发布（publishAt 在以后）的先不发 */
export async function notifyTaskPublished(instanceId: string): Promise<number> {
  try {
    const instance = await prisma.taskInstance.findUnique({
      where: { id: instanceId },
      select: { id: true, title: true, taskType: true, status: true, classId: true, groupIds: true, dueAt: true, publishAt: true },
    });
    if (!instance || instance.status !== "published") return 0;
    if (instance.publishAt && instance.publishAt.getTime() > Date.now()) return 0;
    const studentIds = await assignedStudentIds(instance);
    return createNotifications(
      studentIds.map((userId) => ({
        userId,
        type: "task_published",
        title: `新任务：${instance.title}`,
        body: `截止 ${formatDue(instance.dueAt)}`,
        href: studentTaskHref(instance),
      })),
    );
  } catch (err) {
    console.error("[notification] 新任务通知失败（不影响发布）：", err);
    return 0;
  }
}

/** 成绩公布后通知对应学生，每份提交一条 */
export async function notifyGradesReleased(submissionIds: string[]): Promise<number> {
  if (submissionIds.length === 0) return 0;
  try {
    const subs = await prisma.submission.findMany({
      where: { id: { in: submissionIds }, deletedAt: null, releasedAt: { not: null } },
      select: { id: true, studentId: true, taskInstance: { select: { title: true } }, task: { select: { taskName: true } } },
    });
    return createNotifications(
      subs.map((s) => ({
        userId: s.studentId,
        type: "grade_released",
        title: `成绩已公布：${s.taskInstance?.title ?? s.task?.taskName ?? "任务"}`,
        body: "点开看分数和评语",
        href: `/grades?focus=${s.id}`,
      })),
    );
  } catch (err) {
    console.error("[notification] 成绩公布通知失败（不影响公布）：", err);
    return 0;
  }
}

/**
 * 催交：给还没交的学生发通知（只有能管这个任务的老师或管理员能催）。
 * 返回实际通知到的人数、10 分钟内刚催过而跳过的人数、还没交的人数。
 */
export async function remindMissingStudents(instanceId: string, user: { id: string; role: string }) {
  await assertTaskInstanceWritable(instanceId, user);
  const instance = await prisma.taskInstance.findUnique({
    where: { id: instanceId },
    select: { id: true, title: true, taskType: true, status: true, classId: true, groupIds: true, dueAt: true },
  });
  if (!instance) throw new Error("TASK_INSTANCE_NOT_FOUND");
  if (instance.status !== "published") throw new Error("TASK_INSTANCE_NOT_REMINDABLE");

  const assigned = await assignedStudentIds(instance);
  const submitted = await prisma.submission.findMany({
    where: { taskInstanceId: instanceId, deletedAt: null, studentId: { in: assigned } },
    select: { studentId: true },
    distinct: ["studentId"],
  });
  const done = new Set(submitted.map((s) => s.studentId));
  const missing = assigned.filter((id) => !done.has(id));

  const href = studentTaskHref(instance);
  const body = `截止 ${formatDue(instance.dueAt)}`;
  const recent = await prisma.notification.findMany({
    where: {
      type: "remind",
      href,
      body, // 截止时间刚改过的，要再发一条新的
      userId: { in: missing },
      createdAt: { gte: new Date(Date.now() - REMIND_COOLDOWN_MS) },
    },
    select: { userId: true },
  });
  const recentlyReminded = new Set(recent.map((r) => r.userId));
  const targets = missing.filter((id) => !recentlyReminded.has(id));

  // 催交本身就是发通知，失败要让老师知道，所以这里不吞错误
  const reminded = await insertNotifications(
    targets.map((userId) => ({
      userId,
      type: "remind",
      title: `老师提醒你完成：${instance.title}`,
      body,
      href,
    })),
  );
  void recordUsage({ feature: "remind", action: "send", userId: user.id, role: user.role });
  return { reminded, skippedRecent: missing.length - targets.length, missing: missing.length };
}

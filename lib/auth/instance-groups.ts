import { prisma } from "@/lib/db/prisma";
import type { Prisma } from "@prisma/client";

/**
 * 任务只发给部分小组时（TaskInstance.groupIds 非空），判断学生是否在其中一个组里。
 * groupIds 为空（或老数据里为 NULL）表示发给全班。
 */
export async function isStudentInInstanceGroups(
  groupIds: string[] | null | undefined,
  studentId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<boolean> {
  if (!groupIds?.length) return true;
  const member = await db.studentGroupMember.findFirst({
    where: { groupId: { in: groupIds }, studentId },
    select: { groupId: true },
  });
  return !!member;
}

/** 老师发布或修改任务时，所选小组必须都属于这个班。 */
export async function assertGroupsInClass(
  groupIds: string[] | undefined,
  classId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<void> {
  if (!groupIds?.length) return;
  const count = await db.studentGroup.count({ where: { id: { in: groupIds }, classId } });
  if (count !== new Set(groupIds).size) throw new Error("FORBIDDEN");
}

/**
 * 学生端任务列表的过滤条件：排除「限定了小组、学生不在组里、也没交过」的任务。
 * 老数据里全班任务的 groupIds 既有空数组也有 NULL，cardinality(NULL) 不大于 0，所以都算全班。
 * 学生交过的任务即使后来换组也保留，避免作答记录消失。
 */
export async function studentInstanceFilter(
  studentId: string,
  classId: string,
): Promise<Prisma.TaskInstanceWhereInput> {
  const restricted = await prisma.$queryRaw<{ id: string }[]>`
    SELECT i.id FROM "TaskInstance" i
    WHERE i."classId" = ${classId} AND cardinality(i."groupIds") > 0
      AND NOT EXISTS (SELECT 1 FROM "StudentGroupMember" m
        WHERE m."studentId" = ${studentId} AND m."groupId" = ANY(i."groupIds"))
      AND NOT EXISTS (SELECT 1 FROM "Submission" s
        WHERE s."studentId" = ${studentId} AND s."taskInstanceId" = i.id AND s."deletedAt" IS NULL)
  `;
  return { id: { notIn: restricted.map((row) => row.id) } };
}

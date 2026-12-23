import { prisma } from "@/lib/db/prisma";
import type { Prisma } from "@prisma/client";

export const gradingTaskInclude = {
  simulationConfig: true, quizConfig: true, subjectiveConfig: true,
  scoringCriteria: { orderBy: { order: "asc" } },
  quizQuestions: { orderBy: { order: "asc" } },
  allocationSections: { orderBy: { order: "asc" }, include: { items: { orderBy: { order: "asc" } } } },
} satisfies Prisma.TaskInclude;
export type GradingTask = Prisma.TaskGetPayload<{ include: typeof gradingTaskInclude }>;

/** JSON snapshots preserve the IDs the student was shown. */
export function resolveGradingTask<T extends { taskName: string; taskType: string }>(snapshot: unknown, liveTask: T): T {
  if (snapshot && typeof snapshot === "object" && "taskName" in snapshot && "taskType" in snapshot) {
    return snapshot as T;
  }
  return liveTask;
}
/**
 * 学生看到的任务实例：task 字段换成发布时冻结的那一版，老师之后改了模板、还没同步的内容不带出去。
 * 旧实例没有快照的照旧用现行模板。
 */
export function withFrozenTask<T extends { taskSnapshot: unknown; task: { taskName: string; taskType: string } }>(instance: T): T {
  return { ...instance, task: resolveGradingTask(instance.taskSnapshot, instance.task) };
}
export function freezeTask(task: GradingTask): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(task)) as Prisma.InputJsonValue;
}

export async function loadInstanceGradingTask(instanceId: string) {
  const instance = await prisma.taskInstance.findUnique({ where: { id: instanceId }, include: { task: { include: gradingTaskInclude } } });
  if (!instance) throw new Error("INSTANCE_NOT_FOUND");
  return resolveGradingTask(instance.taskSnapshot, instance.task);
}

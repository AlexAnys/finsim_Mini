import { cardPlanCheck, readPlan, rubricPlanCheck } from "@/lib/learning/plan";
import { parseSpendingCardConfig } from "@/lib/student-card/spending";
import { getCourseActorRole } from "@/lib/auth/actor-role";
import { assertGroupsInClass, studentInstanceFilter } from "@/lib/auth/instance-groups";
import { hasUsableRubric } from "@/lib/utils/task-publish-readiness";
import { loadInstanceGradingTask, freezeTask, resolveGradingTask } from "./task-version";
import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db/prisma";
import { teacherCourseFilter } from "@/lib/services/course.service";
import { logAuditEvent } from "@/lib/services/audit.service";
import { clampTake } from "@/lib/pagination";
import { createTaskInTransaction } from "@/lib/services/task.service";
import type {
  CreatePublishedTaskWithInstanceInput,
  CreateTaskInstanceInput,
  UpdateTaskInstanceInput,
  UpdateTaskInstanceSnapshotInput,
} from "@/lib/validators/task.schema";
import { Prisma } from "@prisma/client";
import { editedQuestions, questionForEdit, sameQuestionContent, type EditedQuizQuestion } from "@/lib/utils/quiz-question-payload";
import { notifyTaskPublished } from "./notification.service";
import { recordUsage } from "./usage.service";

const taskSnapshotInclude = {
  simulationConfig: true,
  quizConfig: true,
  subjectiveConfig: true,
  scoringCriteria: { orderBy: { order: "asc" } },
  allocationSections: {
    orderBy: { order: "asc" },
    include: { items: { orderBy: { order: "asc" } } },
  },
  quizQuestions: { orderBy: { order: "asc" } },
} satisfies Prisma.TaskInclude;

type PublishableTaskConfig = {
  taskType: string;
  simulationConfig?: unknown | null;
  quizConfig?: unknown | null;
  subjectiveConfig?: { prompt?: string | null; allowTextAnswer?: boolean; allowedAttachmentTypes?: string[] } | null;
  quizQuestions?: unknown[] | null;
  scoringCriteria?: unknown;
};

export function assertTaskReadyForPublish(task: PublishableTaskConfig) {
  if (task.taskType === "simulation" && !task.simulationConfig) {
    throw new Error("TASK_CONFIG_INCOMPLETE");
  }

  if (task.taskType === "quiz") {
    if (!task.quizConfig || !Array.isArray(task.quizQuestions) || task.quizQuestions.length === 0) {
      throw new Error("TASK_CONFIG_INCOMPLETE");
    }
  }

  if (task.taskType === "subjective") {
    if (!task.subjectiveConfig?.prompt?.trim() || (task.subjectiveConfig.allowTextAnswer === false && !task.subjectiveConfig.allowedAttachmentTypes?.length)) {
      throw new Error("TASK_CONFIG_INCOMPLETE");
    }
  }
  if ((task.taskType === "simulation" || task.taskType === "subjective") && !hasUsableRubric(task.scoringCriteria)) {
    throw new Error("TASK_RUBRIC_REQUIRED");
  }
  // 新教学模式和作答卡一起用时，账本要能凑出达标方案、对话分工要匹配
  if (task.taskType === "simulation" && task.simulationConfig && typeof task.simulationConfig === "object") {
    const config = task.simulationConfig as { teachingPlan?: unknown; studentCard?: unknown };
    const plan = readPlan(config.teachingPlan);
    const card = parseSpendingCardConfig(config.studentCard);
    if (plan && card && cardPlanCheck(plan, card).error) throw new Error("INVALID_TEACHING_PLAN");
    // 新教学模式按「N分｜行为」逐点评分：写了清单就必须写对，否则会悄悄退回整段描述评分
    const criteria = Array.isArray(task.scoringCriteria) ? (task.scoringCriteria as Parameters<typeof rubricPlanCheck>[0]) : [];
    if (plan && rubricPlanCheck(criteria)) throw new Error("INVALID_TEACHING_RUBRIC");
  }
}

// Slice 4 (B3): admin 应能管理所有 instance（review_arch F-4）。
// userRole === "admin" 短路；否则按原逻辑查 createdBy + courseTeacher 协作。
async function isAuthorizedForInstance(
  instance: { createdBy: string; courseId: string | null },
  userId: string,
  userRole?: string,
): Promise<boolean> {
  if (userRole === "admin") return true;
  if (instance.createdBy === userId) return true;
  if (!instance.courseId) return false;
  const collab = await prisma.courseTeacher.findUnique({
    where: { courseId_teacherId: { courseId: instance.courseId, teacherId: userId } },
  });
  if (collab) return true;
  // 课程负责人也能管协作老师在这门课里发布的任务（和 assertCourseAccess 一致）
  const course = await prisma.course.findUnique({ where: { id: instance.courseId }, select: { createdBy: true } });
  return course?.createdBy === userId;
}

/** 操作记录里写这个人在这门课是什么身份（负责人、协作老师、管理员），不是看任务是不是自己发的。
 * 写库之前就查好：查失败时什么都没做，可以放心重试 */
async function instanceActorRole(instance: { courseId: string | null }, userId: string, userRole = "teacher") {
  if (instance.courseId) return getCourseActorRole(instance.courseId, userId, userRole);
  return userRole === "admin" ? "admin" : "owner";
}

// Slice 1 (B1): patch 中某 key=null 表示"清空"，service 显式删除该 key。
// 在浅 merge 之后跑一遍，把 null 值的键从 merged 里 delete。
function applyClearSemantics(
  merged: Record<string, unknown>,
  patch: Record<string, unknown> | undefined,
): void {
  if (!patch) return;
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete merged[k];
  }
}

type SnapshotRow = Record<string, unknown> & { id?: string };
/**
 * 题目、评分标准按编号对上原来那一行：编号不变，页面没带回来的（难度、知识点标签等）照原样留着。
 * 对不上的、或同一个编号出现第二次的，算新加的，给新编号。改成简答题的，原来的选项去掉；
 * 题目内容改过的，知识点标签清掉（归「未分类」），和改草稿一样，不让新题带着旧题的知识点
 */
function mergeRows(before: unknown, rows: SnapshotRow[]): SnapshotRow[] {
  const stored = new Map((Array.isArray(before) ? (before as SnapshotRow[]) : []).map((row) => [row.id, row]));
  return rows.map((row) => {
    const old = row.id ? stored.get(row.id) : undefined;
    stored.delete(row.id);
    const next = { ...old, ...(row.type === "short_answer" && old?.options ? { options: null } : {}), ...row, id: old?.id ?? randomUUID() };
    if (!old?.knowledgeTagIds) return next;
    const [was, now] = [old, next] as unknown as EditedQuizQuestion[];
    return sameQuestionContent(was, now) ? next : { ...next, knowledgeTagIds: [] };
  });
}

/** 那个班正在用的一份，给新班抄：以前用过的开场白只对那个班正在对话的学生有用，不带过去 */
async function copyFromClass(fromInstanceId: string, taskId: string) {
  const from = await prisma.taskInstance.findUnique({ where: { id: fromInstanceId }, include: { task: { include: taskSnapshotInclude } } });
  if (!from || from.taskId !== taskId) throw new Error("INSTANCE_NOT_FOUND");
  const copy = freezeTask(resolveGradingTask(from.taskSnapshot, from.task)) as { simulationConfig?: { previousOpeningLines?: string[] } | null };
  delete copy.simulationConfig?.previousOpeningLines;
  return copy;
}

export async function createTaskInstance(createdBy: string, input: CreateTaskInstanceInput) {
  await assertGroupsInClass(input.groupIds, input.classId);
  const taskSnapshot = input.fromInstanceId ? await copyFromClass(input.fromInstanceId, input.taskId) : undefined;
  return prisma.taskInstance.create({
    data: {
      title: input.title,
      description: input.description,
      taskId: input.taskId,
      taskType: input.taskType,
      classId: input.classId,
      groupIds: input.groupIds,
      courseId: input.courseId,
      chapterId: input.chapterId,
      sectionId: input.sectionId,
      slot: input.slot as "pre" | "in" | "post" | undefined,
      dueAt: new Date(input.dueAt),
      publishAt: input.publishAt ? new Date(input.publishAt) : undefined,
      attemptsAllowed: input.attemptsAllowed,
      taskSnapshot,
      createdBy,
    },
  });
}

/**
 * Codex-P1-r4: tx-aware 版本 — 让外部 caller 在已开启的 transaction 内复用，
 * 避免嵌套 $transaction（with-task route 把 draft reserve + create 包同一 tx）。
 */
export async function createPublishedTaskWithInstanceInTransaction(
  tx: Prisma.TransactionClient,
  createdBy: string,
  input: CreatePublishedTaskWithInstanceInput,
) {
  await assertGroupsInClass(input.instance.groupIds, input.instance.classId, tx);
  const task = await createTaskInTransaction(tx, createdBy, input.task);
  const taskForSnapshot = await tx.task.findUnique({
    where: { id: task.id },
    include: taskSnapshotInclude,
  });
  if (!taskForSnapshot) throw new Error("TASK_NOT_FOUND");
  assertTaskReadyForPublish(taskForSnapshot);

  const taskSnapshot = JSON.parse(JSON.stringify(taskForSnapshot)) as Prisma.InputJsonValue;
  const instance = await tx.taskInstance.create({
    data: {
      title: input.instance.title,
      description: input.instance.description,
      taskId: task.id,
      taskType: input.task.taskType,
      classId: input.instance.classId,
      groupIds: input.instance.groupIds,
      courseId: input.instance.courseId,
      chapterId: input.instance.chapterId,
      sectionId: input.instance.sectionId,
      slot: input.instance.slot as "pre" | "in" | "post" | undefined,
      dueAt: new Date(input.instance.dueAt),
      publishAt: input.instance.publishAt
        ? new Date(input.instance.publishAt)
        : undefined,
      attemptsAllowed: input.instance.attemptsAllowed,
      status: "published",
      publishedAt: new Date(),
      taskSnapshot,
      createdBy,
    },
  });

  return { task: taskForSnapshot, instance };
}

export async function createPublishedTaskWithInstance(
  createdBy: string,
  input: CreatePublishedTaskWithInstanceInput,
) {
  const output = await prisma.$transaction(async (tx) =>
    createPublishedTaskWithInstanceInTransaction(tx, createdBy, input),
  );

  // Phase3-A · Root cause 1: 任务发布后若是 adaptive quiz，自动 enqueue tagger job
  // （createTask 已有同款；本路径 createPublishedTaskWithInstance 之前漏触发，学生进 adaptive
  //  task 时 < 50% tagged → fallback "知识点诊断暂未启用"，演示卡死）
  if (
    input.task.taskType === "quiz" &&
    input.task.quizConfig?.mode === "adaptive" &&
    (input.task.quizQuestions?.length ?? 0) > 0
  ) {
    try {
      const { enqueueAsyncJob } = await import("./async-job.service");
      await enqueueAsyncJob({
        type: "quiz_question_tag",
        entityType: "task",
        entityId: output.task.id,
        input: { taskId: output.task.id },
        createdBy,
      });
    } catch (err) {
      console.error(
        "[createPublishedTaskWithInstance] 自动触发 quiz_question_tag 失败（不阻塞）：",
        err,
      );
    }
  }

  return output;
}

export async function publishTaskInstance(
  instanceId: string,
  createdBy: string,
  userRole?: string,
) {
  const instance = await prisma.taskInstance.findUnique({
    where: { id: instanceId },
    include: {
      task: {
        include: taskSnapshotInclude,
      },
    },
  });

  if (!instance || !(await isAuthorizedForInstance(instance, createdBy, userRole))) {
    throw new Error("FORBIDDEN");
  }
  if (instance.status !== "draft") {
    throw new Error("INVALID_STATUS");
  }
  // 这个班已经有自己的一份（同一个任务在别的班发布过，老师在任务页改的是这一份）就用它，没有才抄建任务时的
  const task = resolveGradingTask(instance.taskSnapshot, instance.task);
  assertTaskReadyForPublish(task);

  const published = await prisma.taskInstance.update({
    where: { id: instanceId },
    data: {
      status: "published",
      publishedAt: new Date(),
      taskSnapshot: freezeTask(task),
    },
  });
  await notifyTaskPublished(instanceId);
  void recordUsage({ feature: "publish_task", action: "publish", userId: createdBy, role: userRole });
  return published;
}

export async function getTaskInstances(filters: {
  studentId?: string;
  courseId?: string;
  classId?: string;
  status?: string;
  createdBy?: string;
  take?: number;
}) {
  return prisma.taskInstance.findMany({
    where: {
      ...(filters.courseId && { courseId: filters.courseId }),
      ...(filters.classId && { classId: filters.classId }),
      ...(filters.status && { status: filters.status as "draft" | "published" | "closed" | "archived" }),
      // U3：已归档课程的实例从列表消失（保留 standalone courseId=null）。显式按 courseId
      // 查询时不加此闸 —— 直链访问特定课程（含 owner 恢复用）保持可访问（Bucket 5）。
      ...(!filters.courseId && {
        AND: [{ OR: [{ courseId: null }, { course: { deletedAt: null } }] }],
      }),
      ...(filters.studentId && filters.classId && await studentInstanceFilter(filters.studentId, filters.classId)),
      ...(filters.createdBy && {
        OR: [
          { createdBy: filters.createdBy },
          { course: teacherCourseFilter(filters.createdBy) },
        ],
      }),
    },
    include: {
      task: { select: { id: true, taskName: true, taskType: true } },
      class: { select: { id: true, name: true } },
      course: { select: { id: true, courseTitle: true } },
      chapter: { select: { id: true, title: true, order: true } },
      section: { select: { id: true, title: true, order: true } },
      _count: { select: { submissions: { where: { deletedAt: null } } } },
    },
    orderBy: { createdAt: "desc" },
    take: clampTake(filters.take, 100, 200),
  });
}

/** 学生自己在这个任务里交过几份、最近一份是哪份（老师删掉的不算）。只给份数和编号，不带状态和分数。交卷编号给页面对一下：本机要是还留着它，说明那次其实交成功了 */
export async function getOwnHandIns(taskInstanceId: string, studentId: string) {
  const mine = await prisma.submission.findMany({
    where: { taskInstanceId, studentId, deletedAt: null },
    orderBy: { submittedAt: "desc" },
    select: { id: true, requestId: true },
  });
  return { count: mine.length, latestSubmissionId: mine[0]?.id ?? null, latestRequestId: mine[0]?.requestId ?? null };
}

export async function getTaskInstanceById(instanceId: string) {
  return prisma.taskInstance.findUnique({
    where: { id: instanceId },
    include: {
      task: {
        include: {
          simulationConfig: true,
          quizConfig: true,
          subjectiveConfig: true,
          scoringCriteria: { orderBy: { order: "asc" } },
          allocationSections: {
            orderBy: { order: "asc" },
            include: { items: { orderBy: { order: "asc" } } },
          },
          quizQuestions: { orderBy: { order: "asc" } },
        },
      },
      class: true,
      course: { select: { id: true, courseTitle: true } },
      chapter: { select: { id: true, title: true } },
      section: { select: { id: true, title: true } },
      _count: { select: { submissions: { where: { deletedAt: null } } } },
    },
  });
}

/** 9 月 9 日以前交的没有存自己那一份题，回看、重批读的是班级这一份：有这种提交（删掉的也算，能恢复）的班，内容不能再改 */
export async function hasOldHandIns(instanceId: string) {
  return (await prisma.submission.count({ where: { taskInstanceId: instanceId, taskSnapshot: { equals: Prisma.DbNull } } })) > 0;
}

export async function updateTaskInstance(
  instanceId: string,
  createdBy: string,
  input: UpdateTaskInstanceInput,
  userRole?: string,
) {
  const existing = await prisma.taskInstance.findUnique({ where: { id: instanceId } });
  if (!existing || !(await isAuthorizedForInstance(existing, createdBy, userRole))) {
    throw new Error("FORBIDDEN");
  }

  await assertGroupsInClass(input.groupIds, existing.classId);
  let publication: { taskSnapshot: Prisma.InputJsonValue; publishedAt: Date } | undefined;
  if (input.status === "published") {
    const task = await loadInstanceGradingTask(instanceId);
    assertTaskReadyForPublish(task);
    if (existing.status === "draft") publication = { taskSnapshot: freezeTask(task), publishedAt: new Date() };
  }
  const actorRole = await instanceActorRole(existing, createdBy, userRole);
  const updated = await prisma.taskInstance.update({
    where: { id: instanceId },
    data: {
      ...publication,
      ...(input.title && { title: input.title }),
      ...(input.description !== undefined && { description: input.description }),
      ...(input.dueAt && { dueAt: new Date(input.dueAt) }),
      ...(input.publishAt && { publishAt: new Date(input.publishAt) }),
      ...(input.attemptsAllowed !== undefined && { attemptsAllowed: input.attemptsAllowed }),
      ...(input.groupIds && { groupIds: input.groupIds }),
      ...(input.status && { status: input.status }),
    },
  });

  // PR-1 D: 教师改 instance（title / dueAt / status 等）需 audit — PR #13 path 之前漏掉
  await logAuditEvent({
    action: "task_instance.update",
    actorRole,
    actorId: createdBy,
    targetId: instanceId,
    targetType: "TaskInstance",
    metadata: { changedFields: Object.keys(input), title: existing.title },
  });
  // 草稿第一次发布时通知学生（重新开放、改标题等不发）
  if (publication) {
    await notifyTaskPublished(instanceId);
    void recordUsage({ feature: "publish_task", action: "publish", userId: createdBy, role: userRole });
  }

  return updated;
}

export async function deleteTaskInstance(
  instanceId: string,
  createdBy: string,
  userRole?: string,
) {
  const existing = await prisma.taskInstance.findUnique({
    where: { id: instanceId },
    select: { id: true, status: true, createdBy: true, courseId: true, title: true },
  });
  if (!existing || !(await isAuthorizedForInstance(existing, createdBy, userRole))) {
    throw new Error("FORBIDDEN");
  }
  if (existing.status !== "draft" && existing.status !== "closed") {
    throw new Error("TASK_INSTANCE_NOT_DELETABLE");
  }
  const submissionCount = await prisma.submission.count({
    where: { taskInstanceId: instanceId },
  });
  if (submissionCount > 0) {
    throw new Error("INSTANCE_HAS_SUBMISSIONS");
  }
  const actorRole = await instanceActorRole(existing, createdBy, userRole);
  const deleted = await prisma.taskInstance.delete({ where: { id: instanceId } });
  await logAuditEvent({
    action: "task_instance.delete",
    actorRole,
    actorId: createdBy,
    targetId: instanceId,
    targetType: "TaskInstance",
    metadata: { title: existing.title, previousStatus: existing.status },
  });
  return deleted;
}

/**
 * Reopen a closed task instance. Status closed -> published. 写 audit。
 * 用于"误关后挽回"场景，是任务实例状态机第三态。
 */
export async function reopenTaskInstance(
  instanceId: string,
  actorId: string,
  userRole?: string,
) {
  const existing = await prisma.taskInstance.findUnique({
    where: { id: instanceId },
    select: { id: true, status: true, createdBy: true, courseId: true, title: true },
  });
  if (!existing || !(await isAuthorizedForInstance(existing, actorId, userRole))) {
    throw new Error("FORBIDDEN");
  }
  if (existing.status !== "closed") {
    throw new Error("TASK_INSTANCE_NOT_REOPENABLE");
  }
  assertTaskReadyForPublish(await loadInstanceGradingTask(instanceId));
  const actorRole = await instanceActorRole(existing, actorId, userRole);
  const updated = await prisma.taskInstance.update({
    where: { id: instanceId },
    data: { status: "published" },
  });
  await logAuditEvent({
    action: "task_instance.reopen",
    actorRole,
    actorId,
    targetId: instanceId,
    targetType: "TaskInstance",
    metadata: { title: existing.title, previousStatus: "closed" },
  });
  return updated;
}

/**
 * Close a published task instance. Status published -> closed. 写 audit。
 * 关闭后学生 assertTaskInstanceReadable 会拒绝读取（403），已提交的 submission 仍可通过 /grades 查看。
 */
export async function closeTaskInstance(
  instanceId: string,
  actorId: string,
  userRole?: string,
) {
  const existing = await prisma.taskInstance.findUnique({
    where: { id: instanceId },
    select: { id: true, status: true, createdBy: true, courseId: true, title: true },
  });
  if (!existing || !(await isAuthorizedForInstance(existing, actorId, userRole))) {
    throw new Error("FORBIDDEN");
  }
  if (existing.status !== "published") {
    throw new Error("TASK_INSTANCE_NOT_CLOSEABLE");
  }
  const actorRole = await instanceActorRole(existing, actorId, userRole);
  const updated = await prisma.taskInstance.update({
    where: { id: instanceId },
    data: { status: "closed" },
  });
  await logAuditEvent({
    action: "task_instance.close",
    actorRole,
    actorId,
    targetId: instanceId,
    targetType: "TaskInstance",
    metadata: { title: existing.title, previousStatus: "published" },
  });
  return updated;
}

// 老师在任务页改这个班正在用的那一份（学生看到的内容）。
// - 只有能管这次发布的老师和管理员能改；类型对不上的不收；编号、类型、任务名不变
// - 没传的保持原样，null 是清掉
// - 已经交了的读的是学生交卷时存下的那一份，不受影响
export async function updateTaskInstanceSnapshot(
  instanceId: string,
  createdBy: string,
  patch: UpdateTaskInstanceSnapshotInput,
  userRole?: string,
) {
  const existing = await prisma.taskInstance.findUnique({
    where: { id: instanceId },
    select: {
      id: true,
      createdBy: true,
      courseId: true,
      taskType: true,
      status: true,
      taskSnapshot: true,
      task: { include: taskSnapshotInclude },
    },
  });
  if (!existing) throw new Error("INSTANCE_NOT_FOUND");
  if (!(await isAuthorizedForInstance(existing, createdBy, userRole))) {
    throw new Error("FORBIDDEN");
  }
  if (existing.taskType !== patch.taskType) {
    throw new Error("TASK_TYPE_MISMATCH");
  }
  if (await hasOldHandIns(instanceId)) throw new Error("TASK_INSTANCE_HAS_OLD_HAND_INS");

  // Deep-merge patch 顶层键到现有 snapshot，守 id / taskType / taskName 不变
  const currentSnapshot = (existing.taskSnapshot ?? existing.task ?? {}) as Record<string, unknown>;
  const mergedSnapshot: Record<string, unknown> = { ...currentSnapshot };

  if (patch.taskType === "simulation") {
    if (patch.simulationConfig !== undefined) {
      const currentSim = (currentSnapshot.simulationConfig ?? {}) as Record<string, unknown>;
      const nextSim: Record<string, unknown> = { ...currentSim, ...patch.simulationConfig };
      applyClearSemantics(nextSim, patch.simulationConfig as Record<string, unknown>);
      // 正在对话的学生，第一句还是改之前的开场白：旧的留着，交卷核对时照样认
      if (currentSim.openingLine && nextSim.openingLine !== currentSim.openingLine) {
        nextSim.previousOpeningLines = [...new Set([...((currentSim.previousOpeningLines as string[] | undefined) ?? []), currentSim.openingLine])];
      }
      mergedSnapshot.simulationConfig = nextSim;
    }
    if (patch.scoringCriteria !== undefined) {
      mergedSnapshot.scoringCriteria = patch.scoringCriteria;
    }
  } else if (patch.taskType === "quiz") {
    if (patch.quizConfig !== undefined) {
      const currentQuiz = (currentSnapshot.quizConfig ?? {}) as Record<string, unknown>;
      const nextQuiz: Record<string, unknown> = { ...currentQuiz, ...patch.quizConfig };
      applyClearSemantics(nextQuiz, patch.quizConfig as Record<string, unknown>);
      mergedSnapshot.quizConfig = nextQuiz;
    }
    if (patch.quizQuestions !== undefined) {
      mergedSnapshot.quizQuestions = patch.quizQuestions;
    }
    if (patch.scoringCriteria !== undefined) {
      mergedSnapshot.scoringCriteria = patch.scoringCriteria;
    }
  } else if (patch.taskType === "subjective") {
    if (patch.subjectiveConfig !== undefined) {
      const currentSub = (currentSnapshot.subjectiveConfig ?? {}) as Record<string, unknown>;
      const nextSub: Record<string, unknown> = { ...currentSub, ...patch.subjectiveConfig };
      applyClearSemantics(nextSub, patch.subjectiveConfig as Record<string, unknown>);
      mergedSnapshot.subjectiveConfig = nextSub;
    }
    if (patch.scoringCriteria !== undefined) {
      mergedSnapshot.scoringCriteria = patch.scoringCriteria;
    }
  }

  if (patch.requirements !== undefined) mergedSnapshot.requirements = patch.requirements;
  for (const field of ["quizQuestions", "scoringCriteria"] as const) {
    if (Array.isArray(mergedSnapshot[field])) mergedSnapshot[field] = mergeRows(currentSnapshot[field], mergedSnapshot[field]);
  }

  // 守不变字段：强制保留原 id / taskType / taskName（即便 currentSnapshot 里有）
  if (currentSnapshot.id !== undefined) mergedSnapshot.id = currentSnapshot.id;
  if (currentSnapshot.taskType !== undefined) mergedSnapshot.taskType = currentSnapshot.taskType;
  if (currentSnapshot.taskName !== undefined) mergedSnapshot.taskName = currentSnapshot.taskName;

  if (existing.status !== "draft") {
    assertTaskReadyForPublish({ ...mergedSnapshot, taskType: existing.taskType });
    // 页面上已经查过一遍、说得出是哪道题；这里再守一道，不让学生拿到没法作答的题
    const rows = (value: unknown) => (value ?? []) as EditedQuizQuestion[];
    if ("quizQuestions" in patch && editedQuestions(rows(mergedSnapshot.quizQuestions).map(questionForEdit), rows(currentSnapshot.quizQuestions)).problem) {
      throw new Error("QUIZ_QUESTION_INCOMPLETE");
    }
  }

  const actorRole = await instanceActorRole(existing, createdBy, userRole);
  const [updated, gradedCount] = await prisma.$transaction([
    prisma.taskInstance.update({
      where: { id: instanceId, status: existing.status, ...(patch.contentVersion !== undefined && { contentVersion: patch.contentVersion }) },
      data: { taskSnapshot: mergedSnapshot as Prisma.InputJsonValue, contentVersion: { increment: 1 } },
    }),
    prisma.submission.count({
      where: { taskInstanceId: instanceId, status: "graded" },
    }),
  ]).catch((err: unknown) => {
    if (err && typeof err === "object" && "code" in err && err.code === "P2025") throw new Error("TASK_INSTANCE_CHANGED");
    throw err;
  });

  // 有人批过还改了的，操作记录里标 force=true
  await logAuditEvent({
    action: "task_instance.snapshot_update",
    actorRole,
    actorId: createdBy,
    targetId: instanceId,
    targetType: "TaskInstance",
    metadata: {
      taskType: patch.taskType,
      gradedCount,
      ...(gradedCount > 0 && { force: true }),
    },
  });

  return { instance: updated, gradedCount };
}

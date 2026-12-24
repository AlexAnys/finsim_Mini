import { prisma } from "@/lib/db/prisma";
import { clampTake } from "@/lib/pagination";
import { logAuditEvent } from "@/lib/services/audit.service";
import { isFeatureEnabled } from "@/lib/services/feature-flag.service";
import { TEACHING_FEATURE } from "@/lib/learning/plan";
import { recordUsage } from "@/lib/services/usage.service";
import { teacherCourseScope } from "@/lib/services/course.service";
import { assertTaskReadableByStudent } from "@/lib/auth/instance-groups";
import { resolveGradingTask } from "./task-version";
import type { CreateTaskInput, UpdateTaskInput } from "@/lib/validators/task.schema";
import { Prisma } from "@prisma/client";
import { sameQuestionContent } from "@/lib/utils/quiz-question-payload";

// ============================================
// PR-FIX-4 D1: 兼容旧 5 档 [MOOD:] 模板
// ============================================

/**
 * 剥除 systemPrompt 中残留的旧 5 档 [MOOD:] 指令块
 * （PR-7B 已切到 8 档 JSON 协议，运行时由 ai.service.chatReply 注入）。
 *
 * 匹配模式：
 * - 整段 `\n\n【情绪标签】\n在每条回复末尾附加：[MOOD: ...]\n- HAPPY: ... - ANGRY: ...`
 * - 落单的 `[MOOD: HAPPY|NEUTRAL|...]` 列表残片
 *
 * 不动 transcript 里的 [MOOD:] tag（那是 evaluation 阶段的 legacy data，
 * lib/services/ai.service.ts evaluation prompt 仍兼容处理）。
 */
export function stripLegacyMoodBlock(prompt: string | null | undefined): string | undefined {
  if (!prompt) return undefined;
  let cleaned = prompt;
  // 1) 整段【情绪标签】块：从【情绪标签】开始，吃到下一个【块】之前，或字符串末尾。
  //    这样 5 档 [MOOD:] 列表 + 5 行 - HAPPY/.../- ANGRY 全清。
  cleaned = cleaned.replace(
    /\s*【情绪标签】[\s\S]*?(?=\n\s*【|$)/g,
    "",
  );
  // 2) 兜底：落单的 [MOOD: HAPPY|NEUTRAL|... ] 列表残片（无【情绪标签】块）
  cleaned = cleaned.replace(
    /\s*\[MOOD:\s*HAPPY\s*\|[^\]]*\]\s*/g,
    " ",
  );
  // 3) 末尾"在每条回复末尾附加"残句
  cleaned = cleaned.replace(
    /\s*在每条回复末尾附加[：:][^\n]*\n?/g,
    "",
  );
  // 4) "- HAPPY:" / "- NEUTRAL:" / "- CONFUSED:" / "- SKEPTICAL:" / "- ANGRY:" 5 档残行（如果【情绪标签】块没把它们包含进来的兜底）
  cleaned = cleaned.replace(
    /\n\s*-\s*(?:HAPPY|NEUTRAL|CONFUSED|SKEPTICAL|ANGRY)[：:][^\n]*/g,
    "",
  );
  cleaned = cleaned.trim();
  return cleaned === "" ? undefined : cleaned;
}

/**
 * 对 simulationConfig 输入做 D1 兼容处理：仅 strip systemPrompt 字段，
 * 其他字段 byte-EQ 透传。教师编辑保存（update）/ 新建（create）入口都走这个函数。
 */
function sanitizeSimulationConfig<
  T extends { systemPrompt?: string | null } | undefined,
>(config: T): T {
  // null 是老师清空了提示，要原样留着才清得掉（undefined 会被当成「没改」）
  if (!config?.systemPrompt) return config;
  const cleaned = stripLegacyMoodBlock(config.systemPrompt);
  if (cleaned === config.systemPrompt) return config;
  return { ...config, systemPrompt: cleaned ?? null };
}

type SimConfigInput = NonNullable<CreateTaskInput["simulationConfig"]>;

/**
 * 学生作答卡是试做功能：只有开关对这位老师打开时才接受 studentCard 的新增 / 修改 / 去掉，
 * 否则丢掉这个字段（数据库里已有的卡片保持不变）。null 转成数据库空值。
 */
async function prepareStudentCard(config: SimConfigInput, userId: string) {
  const { studentCard, ...rest } = config;
  if (studentCard === undefined || !(await isFeatureEnabled("student_card", userId))) {
    return { data: rest, cardAdded: false };
  }
  return {
    data: { ...rest, studentCard: studentCard === null ? Prisma.DbNull : studentCard },
    cardAdded: studentCard !== null,
  };
}

/** 新教学模式同理：开关对这位老师打开时才接受 teachingPlan 的新增 / 修改 / 关掉，否则丢掉（已有设置不变）。 */
async function prepareTeachingPlan<T extends { teachingPlan?: unknown }>(config: T, userId: string) {
  const { teachingPlan, ...rest } = config;
  if (teachingPlan === undefined || !(await isFeatureEnabled(TEACHING_FEATURE, userId))) {
    return { data: rest, planAdded: false };
  }
  return {
    data: { ...rest, teachingPlan: teachingPlan === null ? Prisma.DbNull : (teachingPlan as Prisma.InputJsonValue) },
    planAdded: teachingPlan !== null,
  };
}

function recordPlanEnabled(taskId: string, userId: string) {
  void recordUsage({ feature: TEACHING_FEATURE, action: "task_enabled", userId, role: "teacher", targetType: "Task", targetId: taskId });
}

function recordCardEnabled(taskId: string, userId: string) {
  void recordUsage({ feature: "student_card", action: "task_enabled", userId, role: "teacher", targetType: "Task", targetId: taskId });
}

// ============================================
// 任务定义 CRUD
// ============================================

export async function createTaskInTransaction(
  tx: Prisma.TransactionClient,
  creatorId: string,
  input: CreateTaskInput,
) {
    // 1. 创建 Task 主记录
    const task = await tx.task.create({
      data: {
        taskType: input.taskType,
        taskName: input.taskName,
        requirements: input.requirements,
        practiceEnabled: input.practiceEnabled,
        creatorId,
      },
    });

    // 2. 创建类型专属配置
    if (input.taskType === "simulation" && input.simulationConfig) {
      const safeConfig = sanitizeSimulationConfig(input.simulationConfig);
      const card = await prepareStudentCard(safeConfig, creatorId);
      const plan = await prepareTeachingPlan(card.data, creatorId);
      await tx.simulationConfig.create({
        data: { taskId: task.id, ...plan.data },
      });
      if (card.cardAdded) recordCardEnabled(task.id, creatorId);
      if (plan.planAdded) recordPlanEnabled(task.id, creatorId);
    }
    if (input.taskType === "quiz" && input.quizConfig) {
      await tx.quizConfig.create({
        data: { taskId: task.id, ...input.quizConfig },
      });
    }
    if (input.taskType === "subjective" && input.subjectiveConfig) {
      await tx.subjectiveConfig.create({
        data: {
          taskId: task.id,
          ...input.subjectiveConfig,
        },
      });
    }

    // 3. 创建评分标准
    if (input.scoringCriteria?.length) {
      await tx.scoringCriterion.createMany({
        data: input.scoringCriteria.map((c) => ({
          taskId: task.id,
          ...c,
        })),
      });
    }

    // 4. 创建资产配置（仅 simulation）
    if (input.taskType === "simulation" && input.allocationSections?.length) {
      for (const section of input.allocationSections) {
        const created = await tx.allocationSection.create({
          data: {
            taskId: task.id,
            label: section.label,
            order: section.order,
          },
        });
        if (section.items?.length) {
          await tx.allocationItem.createMany({
            data: section.items.map((item) => ({
              sectionId: created.id,
              ...item,
            })),
          });
        }
      }
    }

    // 5. 创建测验题目（仅 quiz）
    if (input.taskType === "quiz" && input.quizQuestions?.length) {
      await tx.quizQuestion.createMany({
        data: input.quizQuestions.map((q) => ({
          taskId: task.id,
          type: q.type,
          prompt: q.prompt,
          options: q.options ?? undefined,
          correctOptionIds: q.correctOptionIds ?? [],
          correctAnswer: q.correctAnswer,
          points: q.points,
          difficulty: q.difficulty,
          explanation: q.explanation,
          order: q.order,
        })),
      });
    }

    return task;
}

export async function createTask(creatorId: string, input: CreateTaskInput) {
  const task = await prisma.$transaction((tx) =>
    createTaskInTransaction(tx, creatorId, input),
  );
  // Unit 8: adaptive quiz 任务创建后自动触发知识点 tagging（异步，不阻塞）
  if (
    input.taskType === "quiz" &&
    input.quizConfig?.mode === "adaptive" &&
    (input.quizQuestions?.length ?? 0) > 0
  ) {
    try {
      const { enqueueAsyncJob } = await import("./async-job.service");
      await enqueueAsyncJob({
        type: "quiz_question_tag",
        entityType: "task",
        entityId: task.id,
        input: { taskId: task.id },
        createdBy: creatorId,
      });
    } catch (err) {
      console.error("[createTask] 自动触发 quiz_question_tag 失败（不阻塞）：", err);
    }
  }
  return task;
}

const PUBLISHED = { status: { not: "draft" } } satisfies Prisma.TaskInstanceWhereInput;

/** 发布过（有不是草稿的班级，关闭了的也算）的任务，这一份不能再改、不能再导题：老师改的是班级正在用的那一份（updateTaskInstanceSnapshot） */
export async function assertTaskNotPublished(taskId: string, db: Prisma.TransactionClient = prisma) {
  if (await db.taskInstance.count({ where: { taskId, ...PUBLISHED } })) throw new Error("TASK_ALREADY_PUBLISHED");
}

/** 传了 teacherId（老师来看）时，只列这位老师管得到的班级：任务页上能点进去改的就是这些 */
export async function getTaskById(taskId: string, teacherId?: string) {
  return prisma.task.findUnique({
    where: { id: taskId },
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
      taskInstances: {
        where: teacherId ? { OR: [{ createdBy: teacherId }, { course: teacherCourseScope(teacherId) }] } : undefined,
        select: {
          id: true, title: true, status: true, dueAt: true,
          class: { select: { id: true, name: true } },
        },
        orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
      },
      // 发布过几次：上面只列自己管得到的，不能拿来数
      _count: { select: { taskInstances: { where: PUBLISHED } } },
      creator: { select: { id: true, name: true, email: true } },
    },
  });
}

/**
 * 学生按模板编号看任务：给他能看的那次发布时冻结的内容，老师之后改了模板、还没同步的不带出去。
 * 旧实例没有快照的照旧返回现行模板（去掉别班的发布情况和老师邮箱）。没有能看的实例（含只发给别的小组的）→ FORBIDDEN。
 */
export async function getTaskForStudent(taskId: string, student: { id: string; classId?: string | null }) {
  const readable = await assertTaskReadableByStudent(taskId, student);
  const [instance, live] = await Promise.all([
    prisma.taskInstance.findUnique({ where: { id: readable.id }, select: { taskSnapshot: true } }),
    getTaskById(taskId),
  ]);
  // 这个模板在别的班的发布情况、老师的邮箱只给老师看
  return live && resolveGradingTask(instance?.taskSnapshot, { ...live, taskInstances: undefined, _count: undefined, creator: undefined });
}

export async function getTasksByCreator(
  creatorId: string,
  options: { take?: number } = {},
) {
  return prisma.task.findMany({
    where: { creatorId },
    include: {
      scoringCriteria: { orderBy: { order: "asc" } },
    },
    orderBy: { createdAt: "desc" },
    take: clampTake(options.take, 100, 200),
  });
}

export async function updateTask(taskId: string, creatorId: string, patchData: UpdateTaskInput) {
  // 验证归属
  const existing = await prisma.task.findUnique({
    where: { id: taskId },
    select: { id: true, creatorId: true, taskName: true, taskType: true, requirements: true },
  });
  if (!existing || existing.creatorId !== creatorId) {
    throw new Error("FORBIDDEN");
  }

  // before 关键字段（写入 audit log，避免整 JSON 入库）
  const beforeQuestionCount = await prisma.quizQuestion.count({ where: { taskId } });
  const beforeCriteriaCount = await prisma.scoringCriterion.count({ where: { taskId } });

  const updated = await prisma.$transaction(async (tx) => {
    await assertTaskNotPublished(taskId, tx);
    // 更新主记录
    const task = await tx.task.update({
      where: { id: taskId },
      data: {
        taskName: patchData.taskName,
        requirements: patchData.requirements,
        practiceEnabled: patchData.practiceEnabled,
      },
    });

    // 更新类型专属配置
    if (patchData.simulationConfig && existing.taskType === "simulation") {
      const safeConfig = sanitizeSimulationConfig(patchData.simulationConfig as SimConfigInput);
      const card = await prepareStudentCard(safeConfig, creatorId);
      const plan = await prepareTeachingPlan(card.data, creatorId);
      await tx.simulationConfig.upsert({
        where: { taskId },
        create: { taskId, ...plan.data },
        update: plan.data,
      });
      if (card.cardAdded) recordCardEnabled(taskId, creatorId);
      if (plan.planAdded) recordPlanEnabled(taskId, creatorId);
    }
    if (patchData.quizConfig && existing.taskType === "quiz") {
      await tx.quizConfig.upsert({
        where: { taskId },
        create: { taskId, ...patchData.quizConfig },
        update: patchData.quizConfig,
      });
    }
    if (patchData.subjectiveConfig && existing.taskType === "subjective") {
      await tx.subjectiveConfig.upsert({
        where: { taskId },
        create: { taskId, ...patchData.subjectiveConfig },
        update: patchData.subjectiveConfig,
      });
    }

    // 更新评分标准（全量替换）
    if (patchData.scoringCriteria) {
      await tx.scoringCriterion.deleteMany({ where: { taskId } });
      if (patchData.scoringCriteria.length > 0) {
        await tx.scoringCriterion.createMany({
          data: patchData.scoringCriteria.map((c) => ({ taskId, ...c })),
        });
      }
    }

    // 更新资产配置（全量替换）
    if (patchData.allocationSections) {
      await tx.allocationSection.deleteMany({ where: { taskId } });
      for (const section of patchData.allocationSections) {
        const created = await tx.allocationSection.create({
          data: { taskId, label: section.label, order: section.order },
        });
        if (section.items?.length) {
          await tx.allocationItem.createMany({
            data: section.items.map((item) => ({
              sectionId: created.id,
              ...item,
            })),
          });
        }
      }
    }

    // 更新测验题目（全量替换）
    if (patchData.quizQuestions) {
      // 编辑页不显示难度和知识点标签：原来的题重建时把这两项带过来，不能因为改了别的题就丢了。
      // 题目内容改过的，难度留着，标签清掉，下面会重新打（带着旧标签就不会重打，一直是错的）
      const previous = new Map(
        (await tx.quizQuestion.findMany({
          where: { taskId },
          select: { id: true, difficulty: true, knowledgeTagIds: true, type: true, prompt: true, options: true, correctOptionIds: true, correctAnswer: true },
        })).map((q) => [q.id, q]),
      );
      const keptTags = (q: NonNullable<typeof patchData.quizQuestions>[number]) => {
        const old = q.id ? previous.get(q.id) : undefined;
        return old && sameQuestionContent(old, q) ? old.knowledgeTagIds : [];
      };
      await tx.quizQuestion.deleteMany({ where: { taskId } });
      if (patchData.quizQuestions.length > 0) {
        await tx.quizQuestion.createMany({
          data: patchData.quizQuestions.map((q) => ({
            taskId,
            type: q.type,
            prompt: q.prompt,
            options: q.options ?? undefined,
            correctOptionIds: q.correctOptionIds ?? [],
            correctAnswer: q.correctAnswer,
            points: q.points,
            difficulty: q.difficulty ?? (q.id ? previous.get(q.id)?.difficulty : undefined),
            knowledgeTagIds: keptTags(q),
            explanation: q.explanation,
            order: q.order,
          })),
        });
      }
    }

    return task;
  });

  // Unit 4 audit log — 紧凑 diff，避免整 JSON 入库
  await logAuditEvent({
    action: "task.update",
    actorRole: "owner",
    actorId: creatorId,
    targetId: taskId,
    targetType: "Task",
    metadata: {
      fieldsChanged: Object.keys(patchData),
      before: {
        taskName: existing.taskName,
        requirements: existing.requirements,
        questionCount: beforeQuestionCount,
        criteriaCount: beforeCriteriaCount,
      },
      after: {
        taskName: patchData.taskName ?? existing.taskName,
        questionCount: patchData.quizQuestions
          ? patchData.quizQuestions.length
          : beforeQuestionCount,
        criteriaCount: patchData.scoringCriteria
          ? patchData.scoringCriteria.length
          : beforeCriteriaCount,
      },
    },
  });

  // Phase3-A · Root cause 2: updateTask 会重建 quizQuestions。内容没变的题带着旧标签，新加的和改过的没有标签，
  // 自适应测验要给它们打上（打标签时会跳过已经有的，不多花 AI 费用）。
  const quizQuestionsChanged =
    patchData.quizQuestions !== undefined && patchData.quizQuestions.length > 0;
  if (existing.taskType === "quiz" && quizQuestionsChanged) {
    const liveConfig = await prisma.quizConfig.findUnique({
      where: { taskId },
      select: { mode: true },
    });
    const mode = patchData.quizConfig?.mode ?? liveConfig?.mode;
    if (mode === "adaptive") {
      try {
        const { enqueueAsyncJob } = await import("./async-job.service");
        await enqueueAsyncJob({
          type: "quiz_question_tag",
          entityType: "task",
          entityId: taskId,
          input: { taskId },
          createdBy: creatorId,
        });
      } catch (err) {
        console.error(
          "[updateTask] 自动触发 quiz_question_tag 失败（不阻塞）：",
          err,
        );
      }
    }
  }

  return updated;
}

export async function deleteTask(taskId: string, creatorId: string) {
  const existing = await prisma.task.findUnique({
    where: { id: taskId },
    select: { id: true, creatorId: true, taskName: true },
  });
  if (!existing) throw new Error("TASK_NOT_FOUND");
  if (existing.creatorId !== creatorId) throw new Error("FORBIDDEN");

  // Unit 5a: 拒删有 instance 的 task（实例已派给班级，删了会破坏学生作答）
  const instanceCount = await prisma.taskInstance.count({ where: { taskId } });
  if (instanceCount > 0) {
    const err = new Error("TASK_HAS_INSTANCES") as Error & { instanceCount?: number };
    err.instanceCount = instanceCount;
    throw err;
  }

  await prisma.task.delete({ where: { id: taskId } });
  await logAuditEvent({
    action: "task.delete",
    actorRole: "owner",
    actorId: creatorId,
    targetId: taskId,
    targetType: "Task",
    metadata: { taskName: existing.taskName },
  });
}

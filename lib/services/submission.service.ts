import { isStudentInInstanceGroups } from "@/lib/auth/instance-groups";
import { checkTranscript, usedOpeningLines } from "@/lib/simulation/transcript-receipt";
import { invalidateSubmissionInsights } from "./insight-invalidation";
import { mergeManualEvaluation, studentEvaluation } from "./manual-grade";
import { buildAdaptiveState, buildMasteryReport } from "./quiz-adaptive.service";
import { gradingTaskInclude, resolveGradingTask, freezeTask } from "./task-version";
import { scheduleAsyncJob } from "./async-job.service";
import { getCurrentJobLease } from "./async-job-context";
import { computeReleasedAtForGrading } from "./release-timing";
import { studentTaskView } from "@/lib/utils/student-task-view";
import { studentSafeQuizComment } from "@/lib/utils/quiz-grade-comment";
import { prisma } from "@/lib/db/prisma";
import { Prisma } from "@prisma/client";
import type { CreateSubmissionInput } from "@/lib/validators/submission.schema";
import { assertSubmissionReadable } from "@/lib/auth/resource-access";
import { logAuditEvent } from "@/lib/services/audit.service";
import { clampPage, clampTake } from "@/lib/pagination";
import { checkSpendingCard, parseSpendingCardConfig, spendingRangeIssue } from "@/lib/student-card/spending";
import { isFeaturePaused } from "./feature-flag.service";
import { readPlan, TEACHING_FEATURE } from "@/lib/learning/plan";
import { recordUsage } from "@/lib/services/usage.service";
import { attachmentExtensions } from "@/lib/utils/task-attachment-types";
import { notifyGradesReleased } from "@/lib/services/notification.service";

type UserLike = { id: string; role: string; classId?: string | null };

// PR-SIM-1a D1: 防作弊·学生可见数据剥离辅助
//
// "已分析未公布"语义：grading 完成（status=graded）但教师/cron 还没设 releasedAt → 学生看到的对象需剥离
// score / maxScore / evaluation / feedback / rubricBreakdown / conceptTags / scoreDist 等敏感字段。
//
// 派生 analysisStatus：
// - status=submitted/grading && releasedAt=null  → "pending"
// - status=graded && releasedAt=null             → "analyzed_unreleased"
// - status=graded && releasedAt!=null            → "released"
// - status=failed                                → "pending"（视为待重试，UI 处理）
export type SubmissionAnalysisStatus = "pending" | "analyzed_unreleased" | "released";

export function deriveAnalysisStatus(args: {
  status: string;
  releasedAt: Date | null | undefined;
}): SubmissionAnalysisStatus {
  if (args.status === "graded" && args.releasedAt) return "released";
  if (args.status === "graded") return "analyzed_unreleased";
  return "pending";
}

/**
 * 把含 evaluation / score 的 submission 对象剥离敏感字段，得到学生可见版本。
 * 输入对象保持不可变（返回新对象）。
 *
 * 剥离规则：
 * - 顶层 score / maxScore → null
 * - simulationSubmission / quizSubmission / subjectiveSubmission 的 evaluation / conceptTags → null/[]
 * - 不动 transcript / answers / textAnswer / attachments（学生自己提交的内容仍可见）
 * - 总是附 analysisStatus 字段
 *
 * 公布前不分在排队、批改中、批改失败、已批改还是需复核，对学生一律是 status="submitted"、
 * analysisStatus="pending"，也不带批改时间（负责人 2026-12-18：无论批改失不失败，他们看到的都一样，
 * 都是提交完了，等待成绩公布）。
 *
 * 成绩公布后保留分数和学生作答，仍剥离教师专用信息，包括作答卡核对结果。
 */
export function stripSubmissionForStudent<T extends Record<string, unknown>>(submission: T): T & { analysisStatus: SubmissionAnalysisStatus } {
  const status = String((submission as { status?: unknown }).status ?? "");
  const releasedAt = (submission as { releasedAt?: Date | string | null }).releasedAt ?? null;
  const analysisStatus = deriveAnalysisStatus({
    status,
    releasedAt: releasedAt ? new Date(releasedAt) : null,
  });

  if (analysisStatus === "released") {
    const view = studentTaskView(submission);
    // 批改程序写给老师的话（没批成的说明、待核对的提醒）和没批成的 0 分维度，不给学生看
    for (const sub of ["simulationSubmission", "quizSubmission", "subjectiveSubmission"] as const) {
      const detail = view[sub] as { evaluation?: Record<string, unknown> | null } | null | undefined;
      if (detail?.evaluation) {
        (view as Record<string, unknown>)[sub] = { ...detail, evaluation: studentEvaluation(detail.evaluation, { score: Number(submission.score), maxScore: Number(submission.maxScore) }) };
      }
    }
    const simulation = view.simulationSubmission as { studentCard?: Record<string, unknown> | null } | null | undefined;
    if (simulation?.studentCard && typeof simulation.studentCard === "object") {
      (view as Record<string, unknown>).simulationSubmission = {
        ...simulation,
        studentCard: { ...simulation.studentCard, check: null },
      };
    }
    type QuizSettings = { quizConfig?: { showCorrectAnswer?: boolean }; quizQuestions?: Array<{ id?: string; prompt?: string; correctAnswer?: string | null } | null> };
    type QuizComment = { comment?: string; score?: number; maxScore?: number };
    type QuizAnswer = { questionId?: string; textAnswer?: string; grade?: QuizComment } & Record<string, unknown>;
    type QuizView = { answers?: unknown; evaluation?: ({ quizBreakdown?: Array<QuizComment & { questionId?: string }> } & Record<string, unknown>) | null } & Record<string, unknown>;
    const task = (submission.taskSnapshot ?? submission.task) as QuizSettings | undefined;
    const quiz = view.quizSubmission as QuizView | null | undefined;
    // 老师没开「显示正确答案」：公布后也不把答案给学生，评语里带出的也不给（复制后再改，不动原对象）
    if (!task?.quizConfig?.showCorrectAnswer && quiz) {
      const answers: QuizAnswer[] | null = Array.isArray(quiz.answers) ? quiz.answers : null;
      // 参考答案和学生作答从提交自带的快照里取（view 里的答案已被去掉）；旧数据没有快照时只按关键字判断
      const questions = Array.isArray(task?.quizQuestions) ? task.quizQuestions : [];
      const safe = <I extends QuizComment>(item: I, questionId?: string): I => {
        if (typeof item?.comment !== "string") return item;
        const question = questions.find((q) => q?.id === questionId);
        return { ...item, comment: studentSafeQuizComment({
          comment: item.comment, score: item.score, maxScore: item.maxScore,
          referenceAnswer: question?.correctAnswer, prompt: question?.prompt,
          studentAnswer: answers?.find((a) => a?.questionId === questionId)?.textAnswer,
        }) };
      };
      const quizBreakdown = quiz.evaluation?.quizBreakdown;
      const quizSubmission = {
        ...quiz,
        // 自适应测验逐题批改时存下的评语和上面是同一句
        ...(answers && { answers: answers.map((a) => (a?.grade ? { ...a, grade: safe(a.grade, a.questionId) } : a)) }),
        ...(quiz.evaluation && Array.isArray(quizBreakdown) && { evaluation: { ...quiz.evaluation, quizBreakdown: quizBreakdown.map((item) => safe(item, item?.questionId)) } }),
      };
      return { ...view, quizSubmission, analysisStatus } as T & { analysisStatus: SubmissionAnalysisStatus };
    }
    return { ...view, analysisStatus } as T & { analysisStatus: SubmissionAnalysisStatus };
  }

  // 公布前：剥离敏感字段，也不透露后台批到哪一步
  const stripped: Record<string, unknown> = { ...studentTaskView(submission) };
  stripped.score = null;
  stripped.maxScore = null;
  stripped.status = "submitted";
  // 这几个时间也会说出后台动过没有、老师撤回过没有
  for (const key of ["gradedAt", "releaseSuppressedAt"]) if (key in stripped) stripped[key] = null;
  delete stripped.updatedAt;

  for (const sub of ["simulationSubmission", "quizSubmission", "subjectiveSubmission"] as const) {
    const detail = stripped[sub] as Record<string, unknown> | null | undefined;
    if (detail && typeof detail === "object") {
      const card = detail.studentCard as Record<string, unknown> | null | undefined;
      stripped[sub] = {
        ...detail,
        updatedAt: undefined,
        evaluation: null,
        conceptTags: [],
        // 附件里的文字是批改时才读出来的，有没有它也会说出后台批到了哪
        ...("extractedText" in detail ? { extractedText: null } : {}),
        // 自适应测验边做边批，简答题的得分和 AI 评语记在作答里，公布前一样不给
        ...(Array.isArray(detail.answers)
          ? { answers: (detail.answers as Array<Record<string, unknown>>).map((answer) => (answer?.grade === undefined ? answer : { ...answer, grade: undefined })) }
          : {}),
        // 作答卡的计算 / 原话核对结果和分数一样，公布前不给学生看
        ...(card && typeof card === "object" ? { studentCard: { ...card, check: null } } : {}),
      };
    }
  }

  return { ...stripped, analysisStatus: "pending" } as T & { analysisStatus: SubmissionAnalysisStatus };
}

export async function createSubmission(studentId: string, input: CreateSubmissionInput) {
  if (!input.taskInstanceId) throw new Error("TASK_INSTANCE_REQUIRED");
  let cardSaved = false;
  let created = false;
  const result = await prisma.$transaction(async (tx) => {
    // Serialize attempts, version changes and retries for this assignment.
    await tx.$queryRaw`SELECT id FROM "TaskInstance" WHERE id = ${input.taskInstanceId} FOR UPDATE`;
    const instance = await tx.taskInstance.findUnique({
      where: { id: input.taskInstanceId },
      include: { task: { include: gradingTaskInclude }, course: { select: { deletedAt: true } } },
    });
    if (!instance) throw new Error("TASK_INSTANCE_NOT_FOUND");
    const student = await tx.user.findUnique({ where: { id: studentId }, select: { classId: true, role: true } });
    if (student?.role !== "student" || student.classId !== instance.classId) throw new Error("FORBIDDEN");
    if (input.requestId) {
      const previous = await tx.submission.findUnique({ where: { studentId_requestId: { studentId, requestId: input.requestId } } });
      if (previous) {
        if (previous.taskInstanceId !== instance.id || previous.deletedAt) throw new Error("SUBMISSION_REQUEST_CONFLICT");
        const gradingJob = await tx.asyncJob.findFirst({ where: { type: "submission_grade", entityId: previous.id }, orderBy: { createdAt: "desc" } });
        return { ...previous, gradingJob };
      }
    }
    if (!await isStudentInInstanceGroups(instance.groupIds, studentId, tx)) throw new Error("FORBIDDEN");
    if (instance.status !== "published") throw new Error("TASK_NOT_PUBLISHED");
    if (instance.course?.deletedAt) throw new Error("COURSE_ARCHIVED");
    if (!(input.taskType === "quiz" && input.attemptId) && input.taskVersion !== undefined && input.taskVersion !== instance.contentVersion) throw new Error("TASK_VERSION_CHANGED");
    if (instance.taskId !== input.taskId || instance.taskType !== input.taskType) throw new Error("FORBIDDEN");
    const attemptId = input.taskType === "quiz" ? input.attemptId : undefined;
    const attempt = attemptId ? await tx.quizAttempt.findUnique({ where: { id: attemptId }, include: { submission: true } }) : null;
    if (attemptId && (!attempt || attempt.studentId !== studentId || attempt.taskInstanceId !== instance.id)) throw new Error("FORBIDDEN");
    // 这次作答已经交过（另一台设备先交了）：取回那份。放在次数限制前面，不然明明交上了却说「已达到最大提交次数」
    if (attempt?.submission) {
      // 交过、又被老师删了：不能回「已提交」，让学生重新做一次
      if (attempt.submission.deletedAt) throw new Error("SUBMISSION_REQUEST_CONFLICT");
      const gradingJob = await tx.asyncJob.findFirst({ where: { type: "submission_grade", entityId: attempt.submission.id }, orderBy: { createdAt: "desc" } });
      return { ...attempt.submission, gradingJob };
    }
    if (instance.attemptsAllowed) {
      const count = await tx.submission.count({ where: { studentId, taskInstanceId: instance.id, deletedAt: null } });
      if (count >= instance.attemptsAllowed) throw new Error("MAX_ATTEMPTS_REACHED");
    }
    let task = resolveGradingTask(instance.taskSnapshot, instance.task);
    if (input.taskType === "simulation") {
      // 老师规定了消费卡项数：不符合就不收（卡片暂停使用时不卡学生交卷）
      const card = parseSpendingCardConfig(task.simulationConfig?.studentCard);
      if (card && spendingRangeIssue(card, input.studentCard) && !(await isFeaturePaused("student_card"))) throw new Error("CARD_ITEMS_INVALID");
    }
    let quizAnswers = input.taskType === "quiz" ? input.answers : [];
    let quizAttemptId: string | undefined;
    let masteryReport: Prisma.InputJsonValue | undefined;
    let durationSeconds = input.taskType === "quiz" ? input.durationSeconds : undefined;
    if (input.taskType === "quiz" && (attempt || task.quizConfig?.mode === "adaptive")) {
      if (!attempt) throw new Error("QUIZ_ATTEMPT_REQUIRED");
      if (!attempt.completedAt) throw new Error("QUIZ_ATTEMPT_INCOMPLETE");
      task = resolveGradingTask(attempt.taskSnapshot, task);
      // 到点时 AI 没判成、先存着的那题还不知道对错，不算进掌握报告
      const checkedHistory = (attempt.answers as unknown as Array<{ questionId: string; correct: boolean; ungraded?: boolean }>).filter((a) => !a.ungraded);
      const adaptiveConfig = { maxQuestions: task.quizConfig?.maxQuestions ?? 8, startDifficulty: task.quizConfig?.startDifficulty ?? 5, difficultyStep: task.quizConfig?.difficultyStep ?? 1 };
      masteryReport = buildMasteryReport(buildAdaptiveState(checkedHistory, task.quizQuestions, adaptiveConfig), checkedHistory) as unknown as Prisma.InputJsonValue;
      // Only issued, server-recorded answers can contribute to this sitting.
      task = { ...task, quizQuestions: task.quizQuestions.filter(q => attempt.issuedQuestionIds.includes(q.id)) };
      quizAnswers = (attempt.answers as unknown as typeof quizAnswers);
      quizAttemptId = attempt.id;
      // 限时的按服务器记的起止算用时，最多算到时限；页面报上来的是从打开页面算起，中途离开再打开就不准
      const limitMinutes = task.quizConfig?.timeLimitMinutes;
      if (limitMinutes) durationSeconds = Math.min(limitMinutes * 60, Math.round((attempt.completedAt.getTime() - attempt.createdAt.getTime()) / 1000));
    }
    if (input.taskType === "quiz") {
      const ids = new Set(task.quizQuestions.map(q => q.id));
      if (quizAnswers.some(a => !ids.has(a.questionId)) || new Set(quizAnswers.map(a => a.questionId)).size !== quizAnswers.length) throw new Error("QUIZ_ANSWERS_INVALID");
    }
    const uploads = [];
    if (input.taskType === "subjective") {
      for (const attachment of input.attachments ?? []) {
        const upload = attachment.uploadId
          ? await tx.fileUpload.findUnique({ where: { id: attachment.uploadId } })
          : await tx.fileUpload.findUnique({ where: { filePath: attachment.filePath } });
        if (!upload || upload.ownerId !== studentId) throw new Error("ATTACHMENT_FORBIDDEN");
        const allowed = attachmentExtensions(task.subjectiveConfig?.allowedAttachmentTypes);
        const ext = upload.fileName.split(".").pop()?.toLowerCase();
        if (!ext || !allowed.includes(ext)) throw new Error("ATTACHMENT_TYPE_NOT_ALLOWED");
        uploads.push(upload);
      }
      if (!input.textAnswer?.trim() && uploads.length === 0) throw new Error("SUBMISSION_CONTENT_REQUIRED");
    }
    // 模拟对话：核对每条客户回复的系统凭证，对不上的不自动出分、转老师复核
    const transcriptCheck = input.taskType === "simulation"
      ? checkTranscript({ taskInstanceId: instance.id, studentId }, input.transcript, usedOpeningLines(task.simulationConfig))
      : null;
    const submission = await tx.submission.create({ data: {
      studentId, taskId: input.taskId, taskType: input.taskType, taskInstanceId: instance.id,
      requestId: input.requestId, quizAttemptId, taskSnapshot: freezeTask(task), status: "submitted",
      reviewReason: transcriptCheck && !transcriptCheck.ok ? transcriptCheck.reason : null,
    } });
    created = true;
    if (input.taskType === "simulation") {
      const studentCard = buildStudentCardRecord(task.simulationConfig?.studentCard, input.studentCard, input.transcript, transcriptCheck?.cardReplies ?? []);
      cardSaved = studentCard !== undefined;
      // 新教学模式「AI 访谈学生」不显示资产配置：学生看不到、改不了的配置不存、不进评分
      const interviewer = readPlan(task.simulationConfig?.teachingPlan)?.role === "interviewer" && !(await isFeaturePaused(TEACHING_FEATURE));
      await tx.simulationSubmission.create({ data: { submissionId: submission.id, transcript: input.transcript, assets: interviewer ? undefined : input.assets ?? undefined, studentCard } });
    } else if (input.taskType === "quiz") {
      await tx.quizSubmission.create({ data: { submissionId: submission.id, answers: quizAnswers,
        startedAt: input.startedAt ? new Date(input.startedAt) : undefined,
        finishedAt: input.finishedAt ? new Date(input.finishedAt) : undefined, durationSeconds, evaluation: masteryReport ? { adaptiveMasteryReport: masteryReport } : undefined } });
    } else {
      await tx.subjectiveSubmission.create({ data: { submissionId: submission.id, textAnswer: input.textAnswer,
        attachments: { create: uploads.map(u => ({ fileName: u.fileName, filePath: u.filePath, fileSize: u.fileSize, contentType: u.contentType })) } } });
    }
    const gradingJob = await tx.asyncJob.create({ data: { type: "submission_grade", entityType: "Submission", entityId: submission.id,
      input: { submissionId: submission.id }, createdBy: studentId } });
    return { ...submission, gradingJob };
  }, { timeout: 15000, maxWait: 10000 });
  if (result.gradingJob?.status === "queued") scheduleAsyncJob(result.gradingJob.id);
  if (cardSaved) {
    void recordUsage({ feature: "student_card", action: "submit", userId: studentId, role: "student", targetType: "TaskInstance", targetId: input.taskInstanceId });
  }
  // 功能目录：模拟对话 / 测验 / 主观题各记一次交卷（重复提交同一请求不算）
  if (created) void recordUsage({ feature: input.taskType, action: "submit", userId: studentId, role: "student" });
  return result;
}

/**
 * 学生交的作答卡：只在任务（按发布时快照）启用了卡片时保存；
 * 计算和原话核对在这里按服务端拿到的对话重算，不信前端。
 */
function buildStudentCardRecord(
  rawConfig: unknown,
  answer: Extract<CreateSubmissionInput, { taskType: "simulation" }>["studentCard"],
  transcript: Array<{ id: string; role: string; text: string }>,
  /** 凭证认出的客户对卡片的回应（不靠学生交上来的发送记录） */
  cardReplies: readonly number[],
) {
  const config = parseSpendingCardConfig(rawConfig);
  if (!config || !answer) return undefined;
  const check = checkSpendingCard(config, answer, transcript, cardReplies);
  return { template: config.template, version: config.version, config, answer, check, checkedAt: new Date().toISOString() } as unknown as Prisma.InputJsonValue;
}

export async function getSubmissions(filters: {
  taskInstanceId?: string;
  studentId?: string;
  taskId?: string;
  status?: string;
  page?: number;
  pageSize?: number;
  actor?: UserLike;
  includeDeleted?: boolean;
}) {
  const page = clampPage(filters.page);
  const pageSize = clampTake(filters.pageSize, 20, 100);
  const skip = (page - 1) * pageSize;

  const actorScope: Prisma.SubmissionWhereInput = filters.actor?.role === "teacher" ? { OR: [
    { taskInstanceId: null, task: { creatorId: filters.actor.id } },
    { taskInstance: { createdBy: filters.actor.id } },
    { taskInstance: { course: { OR: [{ createdBy: filters.actor.id }, { teachers: { some: { teacherId: filters.actor.id } } }] } } },
  ] } : {};
  const where: Prisma.SubmissionWhereInput = {
    AND: [actorScope],
    deletedAt: filters.includeDeleted ? { not: null } : null,
    ...(filters.taskInstanceId && { taskInstanceId: filters.taskInstanceId }),
    ...(filters.studentId && { studentId: filters.studentId }),
    ...(filters.taskId && { taskId: filters.taskId }),
    ...(filters.status && { status: filters.status as "submitted" | "grading" | "graded" | "failed" }),
    // U3-F2：已归档课程的提交从列表消失（兑现 D2：学生 /grades 不见已归档课程成绩）。
    // 保留 taskInstanceId=null 的独立提交可见。按显式 taskInstanceId 查询时不加此闸 ——
    // 该路径已有实例访问守卫，且 owner/教师需访问特定实例提交（Bucket 4/5）。
    ...(!filters.taskInstanceId && {
      OR: [
        { taskInstanceId: null },
        { taskInstance: { courseId: null } },
        { taskInstance: { course: { deletedAt: null } } },
      ],
    }),
  };

  const [items, total] = await Promise.all([
    prisma.submission.findMany({
      where,
      include: {
        student: { select: { id: true, name: true, email: true } },
        task: {
          select: {
            id: true,
            taskName: true,
            taskType: true,
            // PR-15 bug 6a: 学生 /grades 评估面板用 criterion.name 显示维度名，
            // 而非 evaluation.rubricBreakdown[].criterionId (CUID); 排序与 grading.service 一致
            scoringCriteria: {
              select: { id: true, name: true, maxPoints: true, order: true },
              orderBy: { order: 'asc' },
            },
          },
        },
        // 提交自带所属课程：任务归档后不在学生任务列表里，课程「成绩」标签仍要能归到这门课
        taskInstance: {
          select: { id: true, title: true, courseId: true, course: { select: { id: true, courseTitle: true } } },
        },
        simulationSubmission: true,
        quizSubmission: true,
        subjectiveSubmission: { include: { attachments: true } },
      },
      orderBy: { submittedAt: "desc" },
      skip,
      take: pageSize,
    }),
    prisma.submission.count({ where }),
  ]);

  return {
    items: items.map(item => ({ ...item, task: resolveGradingTask(item.taskSnapshot, item.task) })),
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  };
}

export async function getSubmissionById(submissionId: string) {
  const submission = await prisma.submission.findUnique({
    where: { id: submissionId },
    include: {
      student: { select: { id: true, name: true, email: true } },
      task: {
        include: {
          scoringCriteria: { orderBy: { order: "asc" } },
          simulationConfig: true,
          quizConfig: true,
          subjectiveConfig: true,
          // 老师批改时要看到题目；学生那边答案和解析由 studentTaskView 去掉
          quizQuestions: { orderBy: { order: "asc" } },
        },
      },
      simulationSubmission: true,
      quizSubmission: true,
      subjectiveSubmission: { include: { attachments: true } },
    },
  });
  return submission ? { ...submission, task: resolveGradingTask(submission.taskSnapshot, submission.task) } : null;
}

export async function updateSubmissionGrade(
  submissionId: string,
  data: {
    status: "grading" | "graded" | "failed";
    score?: number | null;
    maxScore?: number;
    evaluation?: Record<string, unknown>;
    conceptTags?: string[];
    /**
     * PR-SIM-1a D1: 由调用方（grading.service / 教师手动批改）显式传入。
     * - 显式 Date：批改开始时算出来该当场公布；批改要一两分钟，老师可能已改成手动或推迟，写分前按现在的设置再核对一次
     * - null：显式撤回（unrelease）
     * - undefined：保持现有 releasedAt 值不变（grading 中间态、grading.service 当前默认）
     */
    releasedAt?: Date | null;
    /** 老师手动评分：清掉「需复核」标记 */
    clearReview?: boolean;
    /** AI 评分自己拿不准：标「需复核」、成绩先不出；null 清掉上次 AI 评分留下的标记；不传就不动 */
    reviewReason?: string | null;
    /**
     * 老师在批改界面看到的处理状态（界面保存时带上）：锁行后核对，AI 正在批改就拒绝，状态变了也不写，
     * 不拿旧表单覆盖在途或刚批完的结果。不传就照原来的规则直接写（老师的分数为准，晚到的 AI 结果作废）。
     */
    expectedStatus?: "submitted" | "grading" | "graded" | "failed";
  }
) {
  let newlyReleased = false;
  const updated = await prisma.$transaction(async (tx) => {
    const lease = getCurrentJobLease();
    if (lease) {
      const jobs = await tx.$queryRaw<Array<{ status: string; attempts: number }>>`SELECT status, attempts FROM "AsyncJob" WHERE id = ${lease.jobId} FOR UPDATE`;
      if (jobs[0]?.status !== "running" || jobs[0]?.attempts !== lease.attempt) throw new Error("ASYNC_JOB_LEASE_LOST");
    }
    await tx.$queryRaw`SELECT id FROM "Submission" WHERE id = ${submissionId} FOR UPDATE`;
    const current = await tx.submission.findUnique({ where: { id: submissionId } });
    if (!current || current.deletedAt) throw new Error("SUBMISSION_NOT_FOUND");
    if (lease && current.status === "graded") throw new Error("ASYNC_JOB_LEASE_LOST");
    if (data.expectedStatus !== undefined) {
      if (current.status === "grading") throw new Error("SUBMISSION_GRADING_IN_PROGRESS");
      if (current.status !== data.expectedStatus) throw new Error("SUBMISSION_STATUS_CHANGED");
    }
    let releasedAt = data.releasedAt;
    if (releasedAt && current.taskInstanceId) {
      const instance = await tx.taskInstance.findUnique({ where: { id: current.taskInstanceId }, select: { releaseMode: true, autoReleaseAt: true } });
      releasedAt = computeReleasedAtForGrading({ releaseMode: instance?.releaseMode, autoReleaseAt: instance?.autoReleaseAt });
    }
    const submission = await tx.submission.update({
      where: { id: submissionId },
      data: {
        status: data.status,
        score: data.score,
        maxScore: data.maxScore,
        gradedAt: data.status === "graded" ? new Date() : undefined,
        ...(releasedAt !== undefined && { releasedAt: current.releaseSuppressedAt ? null : releasedAt }),
        ...(data.clearReview && { reviewReason: null }),
        ...(data.reviewReason !== undefined && !data.clearReview && { reviewReason: data.reviewReason?.slice(0, 1000) ?? null }),
      },
    });
    newlyReleased = !current.releasedAt && !!submission.releasedAt;

    // 更新类型专属记录的 evaluation + conceptTags
    const hasEval = data.evaluation !== undefined;
    const hasTags = data.conceptTags !== undefined;
    if (hasEval || hasTags) {
      const updateData: {
        evaluation?: import("@prisma/client").Prisma.InputJsonValue;
        conceptTags?: string[];
      } = {};
      if (hasEval) {
        updateData.evaluation = data.evaluation as unknown as import("@prisma/client").Prisma.InputJsonValue;
      }
      if (hasTags) {
        updateData.conceptTags = data.conceptTags ?? [];
      }
      if (submission.taskType === "simulation") {
        await tx.simulationSubmission.update({
          where: { submissionId },
          data: updateData,
        });
      } else if (submission.taskType === "quiz") {
        await tx.quizSubmission.update({
          where: { submissionId },
          data: updateData,
        });
      } else if (submission.taskType === "subjective") {
        await tx.subjectiveSubmission.update({
          where: { submissionId },
          data: updateData,
        });
      }
    }

    if (data.status !== "grading") await invalidateSubmissionInsights(tx, { taskId: submission.taskId, taskInstanceId: submission.taskInstanceId });
    return submission;
  });
  // 批改时就公布的（自动公布、时间已到），提交成功后通知学生；通知失败不影响成绩（体检 1-1）
  if (newlyReleased) await notifyGradesReleased([submissionId]);
  return updated;
}

export async function resetSubmissionForRetry(submissionId: string) {
  return prisma.$transaction(async (tx) => {
    const submission = await tx.submission.update({
      where: { id: submissionId },
      data: {
        status: "submitted",
        score: null,
        maxScore: null,
        gradedAt: null,
        releasedAt: null,
      },
    });

    if (submission.taskType === "simulation") {
      await tx.simulationSubmission.updateMany({
        where: { submissionId },
        data: { evaluation: Prisma.DbNull, conceptTags: [] },
      });
    } else if (submission.taskType === "quiz") {
      await tx.quizSubmission.updateMany({
        where: { submissionId },
        data: { evaluation: Prisma.DbNull, conceptTags: [] },
      });
    } else if (submission.taskType === "subjective") {
      await tx.subjectiveSubmission.updateMany({
        where: { submissionId },
        data: { evaluation: Prisma.DbNull, conceptTags: [] },
      });
    }

    return submission;
  });
}

/**
 * Unit 5b: 撤销批改（graded -> submitted）
 * - 仅 graded submission 可被撤销，否则 SUBMISSION_NOT_GRADED_YET
 * - 清 score / maxScore / gradedAt / releasedAt
 * - 不动 releaseSuppressedAt：这个标记只表示「老师撤回过公布」。撤销批改不新加（否则重新出分后自动公布、一键公布、
 *   首页待公布都会跳过它，学生一直等不到成绩），也不清掉已有的（老师撤回过的，重新出分后仍要老师自己点公布）
 * - **保留** evaluation + conceptTags（与 resetSubmissionForRetry 不同 — 老师参考价值）
 * - audit log submission.ungrade
 */
export async function ungradeSubmission(submissionId: string, actorId: string) {
  const existing = await prisma.submission.findUnique({
    where: { id: submissionId },
    select: { id: true, status: true, taskId: true, taskInstanceId: true, studentId: true, deletedAt: true },
  });
  if (!existing || existing.deletedAt) throw new Error("SUBMISSION_NOT_FOUND");
  if (existing.status !== "graded") {
    throw new Error("SUBMISSION_NOT_GRADED_YET");
  }

  await prisma.$transaction(async tx => {
    await tx.asyncJob.updateMany({ where: { type: "submission_grade", entityId: submissionId, status: { in: ["queued", "running"] } }, data: { status: "canceled", completedAt: new Date() } });
    await tx.submission.update({ where: { id: submissionId, status: "graded", deletedAt: null }, data: { status: "submitted", score: null, maxScore: null, gradedAt: null, releasedAt: null } });
    await invalidateSubmissionInsights(tx, existing);
  });

  await logAuditEvent({
    action: "submission.ungrade",
    actorRole: "owner",
    actorId,
    targetId: submissionId,
    targetType: "Submission",
    metadata: {
      studentId: existing.studentId,
      taskInstanceId: existing.taskInstanceId,
      previousStatus: "graded",
    },
  });
}

export async function deleteSubmission(submissionId: string, user: UserLike) {
  await batchDeleteSubmissions([submissionId], user);
}

export async function batchDeleteSubmissions(ids: string[], user: UserLike | string) {
  const actor = typeof user === "string" ? { id: user, role: "teacher" } : user;
  const uniqueIds = [...new Set(ids)];
  for (const id of uniqueIds) await assertSubmissionReadable(id, actor);
  return prisma.$transaction(async tx => {
    const existing = await tx.submission.findMany({ where: { id: { in: uniqueIds } }, select: { id: true, taskId: true, taskInstanceId: true, status: true, score: true, maxScore: true } });
    if (existing.length !== uniqueIds.length) throw new Error("SUBMISSION_NOT_FOUND");
    // Match worker lock order (job, then submission) to avoid a delete/grade deadlock.
    await tx.asyncJob.updateMany({ where: { type: "submission_grade", entityId: { in: uniqueIds }, status: { in: ["queued", "running"] } }, data: { status: "canceled", completedAt: new Date() } });
    const result = await tx.submission.updateMany({ where: { id: { in: uniqueIds }, deletedAt: null }, data: { deletedAt: new Date(), deletedBy: actor.id } });
    await tx.auditLog.create({ data: { action: "submission.delete", actorId: actor.id, targetType: "Submission", metadata: { actorRole: actor.role, submissions: existing.map(s => ({ ...s, score: s.score?.toString() ?? null, maxScore: s.maxScore?.toString() ?? null })) } } });
    for (const row of existing) await invalidateSubmissionInsights(tx, row);
    return result;
  });
}

export async function restoreSubmission(submissionId: string, user: UserLike) {
  await assertSubmissionReadable(submissionId, user);
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Submission" WHERE id = ${submissionId} FOR UPDATE`;
    const existing = await tx.submission.findUnique({ where: { id: submissionId } });
    if (!existing) throw new Error("SUBMISSION_NOT_FOUND");
    // 没被删（比如点了两次恢复）：原样返回，不然会把正在批改的标成失败
    if (!existing.deletedAt) return existing;
    const restored = await tx.submission.update({ where: { id: submissionId }, data: { deletedAt: null, deletedBy: null, ...(existing.status === "grading" || existing.status === "submitted" ? { status: "failed" } : {}) } });
    await tx.auditLog.create({ data: { action: "submission.restore", actorId: user.id, targetType: "Submission", targetId: submissionId, metadata: { actorRole: user.role } } });
    await invalidateSubmissionInsights(tx, restored);
    return restored;
  });
}


/**
 * 批改已经没人在做了（次数用完时进程断掉，或失败状态没写进去），提交却还停在「已提交 / 批改中」：
 * 标成失败，老师页才会出现「重新批改」和「手动批改」。老师已经重新批改、评过分或删掉的不动。返回有没有改。
 */
export async function failAbandonedGrading(submissionId: string): Promise<boolean> {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Submission" WHERE id = ${submissionId} FOR UPDATE`;
    const submission = await tx.submission.findUnique({ where: { id: submissionId } });
    if (!submission || submission.deletedAt || (submission.status !== "submitted" && submission.status !== "grading")) return false;
    const active = await tx.asyncJob.findFirst({ where: { type: "submission_grade", entityId: submissionId, status: { in: ["queued", "running"] } }, select: { id: true } });
    if (active) return false;
    await tx.submission.update({ where: { id: submissionId }, data: { status: "failed" } });
    await invalidateSubmissionInsights(tx, submission);
    return true;
  });
}

export async function retrySubmissionGrading(submissionId: string, user: UserLike) {
  await assertSubmissionReadable(submissionId, user);
  const job = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "Submission" WHERE id = ${submissionId} FOR UPDATE`;
    const submission = await tx.submission.findUnique({ where: { id: submissionId } });
    if (!submission || submission.deletedAt) throw new Error("SUBMISSION_NOT_FOUND");
    if (submission.status === "graded") throw new Error("SUBMISSION_RETRY_NOT_ALLOWED");
    const active = await tx.asyncJob.findFirst({ where: { type: "submission_grade", entityId: submissionId, status: { in: ["queued", "running"] } } });
    if (active) return active;
    await tx.submission.update({ where: { id: submissionId }, data: { status: "submitted", score: null, maxScore: null, gradedAt: null, releasedAt: null } });
    return tx.asyncJob.create({ data: { type: "submission_grade", entityType: "Submission", entityId: submissionId, input: { submissionId, retriedBy: user.id }, createdBy: user.id } });
  });
  if (job.status === "queued") scheduleAsyncJob(job.id);
  return job;
}

import { answerLabels } from "@/lib/utils/task-quiz-options";
import { isStudentInInstanceGroups } from "@/lib/auth/instance-groups";
import { prisma } from "@/lib/db/prisma";
import type { Prisma } from "@prisma/client";
import { gradingTaskInclude, resolveGradingTask, freezeTask, type GradingTask } from "./task-version";
import { buildAdaptiveState, buildMasteryReport, selectNextQuestion, shouldStop, withCurrentTags } from "./quiz-adaptive.service";

interface CheckedAnswer { questionId: string; selectedOptionIds?: string[]; textAnswer?: string; correct: boolean; grade?: { score: number; maxScore: number; correct: boolean; comment: string } }
function taskFromAttempt(snapshot: Prisma.JsonValue): GradingTask { return snapshot as unknown as GradingTask; }
function settings(task: GradingTask) { return { maxQuestions: task.quizConfig?.maxQuestions ?? 8, startDifficulty: task.quizConfig?.startDifficulty ?? 5, difficultyStep: task.quizConfig?.difficultyStep ?? 1 }; }
function publicQuestion(q: GradingTask["quizQuestions"][number]) { return { id: q.id, type: q.type, prompt: q.prompt, options: q.options, points: q.points }; }

function expired(task: GradingTask, createdAt: Date) {
  const minutes = task.quizConfig?.timeLimitMinutes;
  return !!minutes && Date.now() - createdAt.getTime() > minutes * 60000 + 30000;
}

export async function nextQuizQuestion(taskId: string, instanceId: string, userId: string, attemptId?: string) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "TaskInstance" WHERE id = ${instanceId} FOR UPDATE`;
    const instance = await tx.taskInstance.findUnique({ where: { id: instanceId }, include: { task: { include: gradingTaskInclude } } });
    if (!instance || instance.taskId !== taskId) throw new Error("FORBIDDEN");
    // 分组和次数限制只管学生；老师/管理员「以学生视角预览」照常可用（访问权已由路由校验）
    let role: string | null | undefined;
    const isStudent = async () => (role ??= (await tx.user.findUnique({ where: { id: userId }, select: { role: true } }))?.role ?? null) === "student";
    if (instance.groupIds?.length && await isStudent() && !await isStudentInInstanceGroups(instance.groupIds, userId, tx)) throw new Error("FORBIDDEN");
    // 新开一次作答时冻结的卷子用这一份：内容是发布时那一版，只把后来才打好的知识点标签补上（已经开始的作答不动）
    const task = withCurrentTags(resolveGradingTask(instance.taskSnapshot, instance.task), instance.task.quizQuestions);
    if (task.quizConfig?.mode !== "adaptive") throw new Error("MODE_NOT_ADAPTIVE");
    const saved = attemptId ? await tx.quizAttempt.findUnique({ where: { id: attemptId }, include: { submission: { select: { deletedAt: true } } } }) : null;
    if (attemptId && !saved) throw new Error("QUIZ_ATTEMPT_NOT_FOUND");
    if (saved && (saved.studentId !== userId || saved.taskInstanceId !== instanceId)) throw new Error("FORBIDDEN");
    // 没带编号，或那次作答交卷后被老师删了（让学生重做）：接上最近一次还没交卷的作答（含已答完未点交卷的），
    // 换设备也能交，不会白占次数；没有就新开一次
    let attempt = saved && !saved.submission?.deletedAt
      ? saved
      : await tx.quizAttempt.findFirst({ where: { studentId: userId, taskInstanceId: instanceId, submission: null }, orderBy: { createdAt: "desc" } });
    if (!attempt) {
      if (instance.attemptsAllowed && await isStudent()) {
        const where = { taskInstanceId: instanceId, studentId: userId };
        const [submitted, pending] = await Promise.all([
          tx.submission.count({ where: { ...where, deletedAt: null } }),
          tx.quizAttempt.count({ where: { ...where, submission: null } }),
        ]);
        if (submitted + pending >= instance.attemptsAllowed) throw new Error("MAX_ATTEMPTS_REACHED");
      }
      attempt = await tx.quizAttempt.create({ data: { studentId: userId, taskInstanceId: instanceId, taskSnapshot: freezeTask(task), issuedQuestionIds: [], answers: [] } });
    }
    const frozen = taskFromAttempt(attempt.taskSnapshot);
    const history = attempt.answers as unknown as CheckedAnswer[];
    const config = settings(frozen);
    const state = buildAdaptiveState(history, frozen.quizQuestions, config);
    const unansweredId = attempt.issuedQuestionIds.find(id => !history.some(a => a.questionId === id));
    const next = unansweredId ? frozen.quizQuestions.find(q => q.id === unansweredId) : selectNextQuestion(state, frozen.quizQuestions, config);
    if (attempt.completedAt || expired(frozen, attempt.createdAt) || (!unansweredId && (shouldStop(state, config) || !next))) {
      await tx.quizAttempt.update({ where: { id: attempt.id }, data: { completedAt: attempt.completedAt ?? new Date() } });
      return { attemptId: attempt.id, done: true, masteryReport: buildMasteryReport(state, history) };
    }
    const question = frozen.quizQuestions.find(q => q.id === next?.id);
    if (!question) throw new Error("QUESTION_NOT_FOUND");
    if (!unansweredId) await tx.quizAttempt.update({ where: { id: attempt.id }, data: { issuedQuestionIds: { push: question.id } } });
    return { attemptId: attempt.id, done: false, nextQuestion: publicQuestion(question), progress: { answered: history.length, maxQuestions: config.maxQuestions, coveredKnowledgePoints: state.abilities.size } };
  });
}

export async function checkQuizAttemptAnswer(attemptId: string, instanceId: string, userId: string, questionId: string, answer: { selectedOptionIds?: string[]; textAnswer?: string }) {
  const attempt = await prisma.quizAttempt.findUnique({ where: { id: attemptId }, include: { taskInstance: { select: { createdBy: true } } } });
  if (!attempt || attempt.studentId !== userId || attempt.taskInstanceId !== instanceId || !attempt.issuedQuestionIds.includes(questionId)) throw new Error("FORBIDDEN");
  if (attempt.completedAt) throw new Error("QUIZ_ATTEMPT_COMPLETE");
  const task = taskFromAttempt(attempt.taskSnapshot);
  if (expired(task, attempt.createdAt)) throw new Error("QUIZ_ATTEMPT_COMPLETE");
  if (task.quizConfig?.mode !== "adaptive") throw new Error("MODE_NOT_ADAPTIVE");
  const question = task.quizQuestions.find(q => q.id === questionId);
  if (!question) throw new Error("QUESTION_NOT_FOUND");
  const prior = (attempt.answers as unknown as CheckedAnswer[]).find(a => a.questionId === questionId);
  let checked: CheckedAnswer;
  if (prior) checked = prior;
  else if (question.type === "short_answer") {
    if (!answer.textAnswer?.trim()) throw new Error("SUBMISSION_CONTENT_REQUIRED");
    const { gradeShortAnswer } = await import("./grading.service");
    const grade = await gradeShortAnswer(userId, attempt.taskInstance.createdBy, question.prompt, answer.textAnswer, question.correctAnswer ?? "", question.points);
    checked = { questionId, textAnswer: answer.textAnswer, correct: grade.correct, grade };
  } else {
    const ids = [...new Set(answerLabels(question.type, answer.selectedOptionIds, question.options))].sort();
    const correct = [...new Set(answerLabels(question.type, question.correctOptionIds, question.options))].sort();
    checked = { questionId, selectedOptionIds: ids, correct: correct.length > 0 && ids.length === correct.length && ids.every((id, i) => id === correct[i]) };
  }
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "QuizAttempt" WHERE id = ${attemptId} FOR UPDATE`;
    const current = await tx.quizAttempt.findUnique({ where: { id: attemptId } });
    if (!current || current.completedAt) throw new Error("QUIZ_ATTEMPT_COMPLETE");
    if (expired(task, current.createdAt)) throw new Error("QUIZ_ATTEMPT_COMPLETE");
    const answers = current.answers as unknown as CheckedAnswer[];
    const stored = answers.find(a => a.questionId === questionId) ?? checked;
    if (!answers.some(a => a.questionId === questionId)) await tx.quizAttempt.update({ where: { id: attemptId }, data: { answers: [...answers, checked] as unknown as Prisma.InputJsonValue } });
    return { correct: stored.correct, ...(task.quizConfig?.showCorrectAnswer && { correctOptionIds: question.correctOptionIds }) };
  });
}

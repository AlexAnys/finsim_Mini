import { answerLabels } from "@/lib/utils/task-quiz-options";
import { isStudentInInstanceGroups } from "@/lib/auth/instance-groups";
import { prisma } from "@/lib/db/prisma";
import type { Prisma, QuizAttempt } from "@prisma/client";
import { gradingTaskInclude, resolveGradingTask, freezeTask, type GradingTask } from "./task-version";
import { buildAdaptiveState, buildMasteryReport, selectNextQuestion, shouldStop } from "./quiz-adaptive.service";

/** ungraded：到点后交上来、AI 当时没判成的简答题，先存着，交卷批改时再判；不算进掌握报告 */
interface CheckedAnswer { ungraded?: boolean; questionId: string; selectedOptionIds?: string[]; textAnswer?: string; correct: boolean; grade?: { score: number; maxScore: number; correct: boolean; comment: string } }
function taskFromAttempt(snapshot: Prisma.JsonValue): GradingTask { return snapshot as unknown as GradingTask; }
function settings(task: GradingTask) { return { maxQuestions: task.quizConfig?.maxQuestions ?? 8, startDifficulty: task.quizConfig?.startDifficulty ?? 5, difficultyStep: task.quizConfig?.difficultyStep ?? 1 }; }
function publicQuestion(q: GradingTask["quizQuestions"][number]) { return { id: q.id, type: q.type, prompt: q.prompt, options: q.options, points: q.points }; }

/** 到点后再留 30 秒，让学生把手上这一题交上来 */
function expired(task: GradingTask, createdAt: Date) {
  const minutes = task.quizConfig?.timeLimitMinutes;
  return !!minutes && Date.now() - createdAt.getTime() > minutes * 60000 + 30000;
}

/** 限时还剩几秒（到点后是负数），不限时为 null；用秒数不用时刻，免得学生设备的时钟不准 */
function secondsLeft(task: GradingTask, createdAt: Date): number | null {
  const minutes = task.quizConfig?.timeLimitMinutes;
  return minutes ? Math.round((createdAt.getTime() + minutes * 60000 - Date.now()) / 1000) : null;
}

export async function nextQuizQuestion(taskId: string, instanceId: string, userId: string, attemptId?: string, timeUp = false) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "TaskInstance" WHERE id = ${instanceId} FOR UPDATE`;
    const instance = await tx.taskInstance.findUnique({ where: { id: instanceId }, include: { task: { include: gradingTaskInclude } } });
    if (!instance || instance.taskId !== taskId) throw new Error("FORBIDDEN");
    // 分组和次数限制只管学生；老师/管理员「以学生视角预览」照常可用（访问权已由路由校验）
    let role: string | null | undefined;
    const isStudent = async () => (role ??= (await tx.user.findUnique({ where: { id: userId }, select: { role: true } }))?.role ?? null) === "student";
    if (instance.groupIds?.length && await isStudent() && !await isStudentInInstanceGroups(instance.groupIds, userId, tx)) throw new Error("FORBIDDEN");
    const task = resolveGradingTask(instance.taskSnapshot, instance.task);
    if (task.quizConfig?.mode !== "adaptive") throw new Error("MODE_NOT_ADAPTIVE");
    const saved = attemptId ? await tx.quizAttempt.findUnique({ where: { id: attemptId }, include: { submission: { select: { deletedAt: true } } } }) : null;
    if (attemptId && !saved) throw new Error("QUIZ_ATTEMPT_NOT_FOUND");
    if (saved && (saved.studentId !== userId || saved.taskInstanceId !== instanceId)) throw new Error("FORBIDDEN");
    // 没带编号，或那次作答交卷后被老师删了（让学生重做）：接上最近一次还没交卷的作答（含已答完未点交卷的），
    // 换设备也能交，不会白占次数；没有就新开一次
    const mine = { taskInstanceId: instanceId, studentId: userId };
    const submitted = await tx.submission.count({ where: { ...mine, deletedAt: null } });
    const pending: QuizAttempt[] = saved && !saved.submission?.deletedAt ? [saved] : await tx.quizAttempt.findMany({ where: { ...mine, submission: null }, orderBy: { createdAt: "desc" } });
    // 交过以后又点进来看了一眼、一题没答就过了时间的那次不接着用：接着用只能交一份 0 分，把原来的成绩盖掉。
    // 老师的预览过了时间也一样，不然再也预览不了。页面正开着、刚好到点（timeUp）时照常结束，不能又从头倒数
    const wasted: QuizAttempt[] = [];
    if (!timeUp) for (const a of pending) {
      if (a.id === saved?.id && saved.submission) continue;
      if (expired(taskFromAttempt(a.taskSnapshot), a.createdAt) && (await isStudent() ? submitted > 0 && (a.answers as unknown[]).length === 0 : true)) wasted.push(a);
    }
    let attempt = pending.find((a) => !wasted.includes(a));
    if (!attempt) {
      if (instance.attemptsAllowed && await isStudent() && submitted >= instance.attemptsAllowed) throw new Error("MAX_ATTEMPTS_REACHED");
      const fresh = { taskSnapshot: freezeTask(task), issuedQuestionIds: [], answers: [], completedAt: null, createdAt: new Date() };
      // 作废的那次清空了重新用，不留一堆没交的作答（换班时会被当成「还有没交的」）
      attempt = wasted[0]
        ? await tx.quizAttempt.update({ where: { id: wasted[0].id }, data: fresh })
        : await tx.quizAttempt.create({ data: { studentId: userId, taskInstanceId: instanceId, ...fresh } });
    }
    // 除了这一次，以前还交过没有（回执丢了再打开的，这一次自己就是交过的那份，不算）
    const handedInBefore = submitted > (attempt.id === saved?.id && saved.submission ? 1 : 0);
    const frozen = taskFromAttempt(attempt.taskSnapshot);
    const history = attempt.answers as unknown as CheckedAnswer[];
    const config = settings(frozen);
    const judged = history.filter((a) => !a.ungraded);
    const state = buildAdaptiveState(judged, frozen.quizQuestions, config);
    const unansweredId = attempt.issuedQuestionIds.find(id => !history.some(a => a.questionId === id));
    const next = unansweredId ? frozen.quizQuestions.find(q => q.id === unansweredId) : selectNextQuestion(state, frozen.quizQuestions, config);
    const left = secondsLeft(frozen, attempt.createdAt);
    // 到点后多留的 30 秒只给手上这一题，不再发新题
    if (attempt.completedAt || expired(frozen, attempt.createdAt) || (!unansweredId && (shouldStop(state, config) || !next || (left !== null && left <= 0)))) {
      await tx.quizAttempt.update({ where: { id: attempt.id }, data: { completedAt: attempt.completedAt ?? new Date() } });
      return { attemptId: attempt.id, done: true, timedOut: left !== null && left <= 0, handedInBefore, answered: history.length, masteryReport: buildMasteryReport(state, judged) };
    }
    const question = frozen.quizQuestions.find(q => q.id === next?.id);
    if (!question) throw new Error("QUESTION_NOT_FOUND");
    if (!unansweredId) await tx.quizAttempt.update({ where: { id: attempt.id }, data: { issuedQuestionIds: { push: question.id } } });
    return { attemptId: attempt.id, done: false, nextQuestion: publicQuestion(question), progress: { answered: history.length, maxQuestions: config.maxQuestions, coveredKnowledgePoints: state.abilities.size }, secondsLeft: left, handedInBefore };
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
    try {
      const grade = await gradeShortAnswer(userId, attempt.taskInstance.createdBy, question.prompt, answer.textAnswer, question.correctAnswer ?? "", question.points);
      checked = { questionId, textAnswer: answer.textAnswer, correct: grade.correct, grade };
    } catch (err) {
      // 还有时间就让学生重试；到点了没机会再交，先把答案存下，交卷批改时会再判
      if ((secondsLeft(task, attempt.createdAt) ?? 1) > 0) throw err;
      checked = { questionId, textAnswer: answer.textAnswer, correct: false, ungraded: true };
    }
  } else {
    const ids = [...new Set(answerLabels(question.type, answer.selectedOptionIds, question.options))].sort();
    const correct = [...new Set(answerLabels(question.type, question.correctOptionIds, question.options))].sort();
    checked = { questionId, selectedOptionIds: ids, correct: correct.length > 0 && ids.length === correct.length && ids.every((id, i) => id === correct[i]) };
  }
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "QuizAttempt" WHERE id = ${attemptId} FOR UPDATE`;
    const current = await tx.quizAttempt.findUnique({ where: { id: attemptId } });
    // 有没有超时只看学生交上来的那一刻（上面已判）：简答题要等 AI 判几秒到几十秒，这里再判一次会把按时交的答案丢掉
    if (!current || current.completedAt) throw new Error("QUIZ_ATTEMPT_COMPLETE");
    const answers = current.answers as unknown as CheckedAnswer[];
    const stored = answers.find(a => a.questionId === questionId) ?? checked;
    if (!answers.some(a => a.questionId === questionId)) await tx.quizAttempt.update({ where: { id: attemptId }, data: { answers: [...answers, checked] as unknown as Prisma.InputJsonValue } });
    return { correct: stored.correct, ...(task.quizConfig?.showCorrectAnswer && { correctOptionIds: question.correctOptionIds }) };
  });
}

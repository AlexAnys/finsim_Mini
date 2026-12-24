import { answerLabels } from "@/lib/utils/task-quiz-options";
import { isStudentInInstanceGroups } from "@/lib/auth/instance-groups";
import { prisma } from "@/lib/db/prisma";
import type { Prisma, QuizAttempt } from "@prisma/client";
import { gradingTaskInclude, resolveGradingTask, freezeTask, type GradingTask } from "./task-version";
import { buildAdaptiveState, buildMasteryReport, selectNextQuestion, shouldStop, withCurrentTags } from "./quiz-adaptive.service";

/**
 * ungraded：限时测验的简答题，一交上来就先存着，AI 判完再补上分；到点还没判成的留给交卷批改时判，不算进掌握报告。
 * retry：AI 没判成、当时还有时间，学生可以改了再交
 */
interface CheckedAnswer { ungraded?: boolean; retry?: boolean; questionId: string; selectedOptionIds?: string[]; textAnswer?: string; correct: boolean; grade?: { score: number; maxScore: number; correct: boolean; comment: string } }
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
    // 和存答案的那一步排队：不然刚存下的答案，可能被下面「一题没答，清空重来」盖掉
    await tx.$queryRaw`SELECT id FROM "QuizAttempt" WHERE "taskInstanceId" = ${instanceId} AND "studentId" = ${userId} FOR UPDATE`;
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
    const mine = { taskInstanceId: instanceId, studentId: userId };
    const submitted = await tx.submission.count({ where: { ...mine, deletedAt: null } });
    const pending: QuizAttempt[] = saved && !saved.submission?.deletedAt ? [saved] : await tx.quizAttempt.findMany({ where: { ...mine, submission: null }, orderBy: { createdAt: "desc" } });
    // 点进来看了一眼、一题没答就过了时间的那次不接着用：接着用只能交一份 0 分。
    // 老师的预览过了时间也一样，不然再也预览不了。页面正开着、刚好到点（timeUp）时照常结束，不能又从头倒数
    const wasted: QuizAttempt[] = [];
    if (!timeUp) for (const a of pending) {
      if (a.id === saved?.id && saved.submission) continue;
      if (expired(taskFromAttempt(a.taskSnapshot), a.createdAt) && ((a.answers as unknown[]).length === 0 || !await isStudent())) wasted.push(a);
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
    // 这一次自己就是交过的那份（回执丢了再打开，或另一台设备先交了）
    const handedIn = attempt.id === saved?.id && !!saved.submission;
    // 除了这一次，以前还交过没有
    const handedInBefore = submitted > (handedIn ? 1 : 0);
    const frozen = taskFromAttempt(attempt.taskSnapshot);
    const history = attempt.answers as unknown as CheckedAnswer[];
    const config = settings(frozen);
    const left = secondsLeft(frozen, attempt.createdAt);
    const judged = history.filter((a) => !a.ungraded);
    const state = buildAdaptiveState(judged, frozen.quizQuestions, config);
    // 还有时间时，没判成的那题再给学生看一遍、可以重交；到点了就算答过，交卷批改时再判
    const settled = left !== null && left <= 0 ? history : judged;
    const unansweredId = attempt.issuedQuestionIds.find(id => !settled.some(a => a.questionId === id));
    const next = unansweredId ? frozen.quizQuestions.find(q => q.id === unansweredId) : selectNextQuestion(state, frozen.quizQuestions, config);
    // 到点后多留的 30 秒只给手上这一题，不再发新题
    if (attempt.completedAt || expired(frozen, attempt.createdAt) || (!unansweredId && (shouldStop(state, config) || !next || (left !== null && left <= 0)))) {
      // 限时没答完就到点：还差的题按卷子顺序算进来，批改时记「未作答」0 分，和固定题目一样。答满的、题库出完的本来就不差
      const issued = attempt.issuedQuestionIds;
      const missed = frozen.quizQuestions.map((q) => q.id).filter((id) => !issued.includes(id)).slice(0, Math.max(0, config.maxQuestions - issued.length));
      if (!attempt.completedAt) await tx.quizAttempt.update({ where: { id: attempt.id }, data: { completedAt: new Date(), issuedQuestionIds: [...issued, ...missed] } });
      // 答完了还没点交卷的，页面到点自动交。作业先截止的，提前半分钟交，免得早就答完的被算成迟交
      const toDue = instance.dueAt ? Math.round((instance.dueAt.getTime() - Date.now()) / 1000) : 0;
      const handInLeft = left !== null && toDue > 0 ? Math.min(left, Math.max(0, toDue - 30)) : left;
      return { attemptId: attempt.id, done: true, timedOut: left !== null && left <= 0, secondsLeft: handInLeft, pastDue: !!instance.dueAt && instance.dueAt.getTime() < Date.now(), handedIn, handedInBefore, answered: history.length, masteryReport: buildMasteryReport(state, judged) };
    }
    const question = frozen.quizQuestions.find(q => q.id === next?.id);
    if (!question) throw new Error("QUESTION_NOT_FOUND");
    if (!unansweredId) await tx.quizAttempt.update({ where: { id: attempt.id }, data: { issuedQuestionIds: { push: question.id } } });
    return { attemptId: attempt.id, done: false, nextQuestion: { ...publicQuestion(question), savedAnswer: history.find(a => a.questionId === question.id)?.textAnswer }, progress: { answered: settled.length, maxQuestions: config.maxQuestions, coveredKnowledgePoints: state.abilities.size }, secondsLeft: left, handedInBefore };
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
  const reply = (a: CheckedAnswer) => ({ correct: a.correct, ...(task.quizConfig?.showCorrectAnswer && { correctOptionIds: question.correctOptionIds }) });
  const prior = (attempt.answers as unknown as CheckedAnswer[]).find(a => a.questionId === questionId);
  if (prior && !prior.ungraded) return reply(prior); // 判过的不再改
  /** 锁住这次作答再写这一题；已经有一份时，只有 replaceable 说可以才换。返回最后留下的那份 */
  const save = (mine: CheckedAnswer, replaceable: (old: CheckedAnswer) => boolean = () => false) => prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "QuizAttempt" WHERE id = ${attemptId} FOR UPDATE`;
    const current = await tx.quizAttempt.findUnique({ where: { id: attemptId } });
    // 有没有超时只看学生交上来的那一刻（上面已判）：简答题要等 AI 判几秒到几十秒，这里再判一次会把按时交的答案丢掉。
    // 开始时间变了，说明这期间已经清空重来，判的是上一次的答案，不能写进去
    if (!current || current.completedAt || current.createdAt.getTime() !== attempt.createdAt.getTime()) throw new Error("QUIZ_ATTEMPT_COMPLETE");
    const answers = current.answers as unknown as CheckedAnswer[];
    const old = answers.find(a => a.questionId === questionId);
    if (old && !replaceable(old)) return old;
    await tx.quizAttempt.update({ where: { id: attemptId }, data: { answers: [...answers.filter(a => a !== old), mine] as unknown as Prisma.InputJsonValue } });
    return mine;
  });
  if (question.type !== "short_answer") {
    const ids = [...new Set(answerLabels(question.type, answer.selectedOptionIds, question.options))].sort();
    const correct = [...new Set(answerLabels(question.type, question.correctOptionIds, question.options))].sort();
    return reply(await save({ questionId, selectedOptionIds: ids, correct: correct.length > 0 && ids.length === correct.length && ids.every((id, i) => id === correct[i]) }));
  }
  const textAnswer = answer.textAnswer;
  if (!textAnswer?.trim()) throw new Error("SUBMISSION_CONTENT_REQUIRED");
  const left = secondsLeft(task, attempt.createdAt);
  const waiting: CheckedAnswer = { questionId, textAnswer, correct: false, ungraded: true };
  if (left !== null) {
    // 限时的先存下再判：判的这几秒到几十秒里刷新页面、或别的页面到点结束了测验，答案也还在，交卷批改时会再判。
    // 到点后送来的不换掉正在判的那份，免得另一个页面上的旧草稿盖掉学生自己交的
    const stored = await save(waiting, old => !!old.ungraded && (left > 0 || !!old.retry));
    if (stored !== waiting) return reply(stored);
  }
  // 判的这段时间里学生可能已经改了重交，只给自己判的那份补分
  const stillMine = (old: CheckedAnswer) => !!old.ungraded && old.textAnswer === textAnswer;
  const { gradeShortAnswer } = await import("./grading.service");
  let grade: NonNullable<CheckedAnswer["grade"]>;
  try {
    grade = await gradeShortAnswer(userId, attempt.taskInstance.createdBy, question.prompt, textAnswer, question.correctAnswer ?? "", question.points);
  } catch (err) {
    // 到点了没机会再交，就留着刚才存下的；还有时间就让学生重试
    if ((secondsLeft(task, attempt.createdAt) ?? 1) <= 0) return reply(waiting);
    if (left !== null) await save({ ...waiting, retry: true }, stillMine);
    throw err;
  }
  return reply(await save({ questionId, textAnswer, correct: grade.correct, grade }, stillMine));
}

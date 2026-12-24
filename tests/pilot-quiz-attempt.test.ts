import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db/prisma", () => ({ prisma: {
  $queryRaw: vi.fn(), $transaction: vi.fn(), taskInstance: { findUnique: vi.fn() },
  quizAttempt: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() }, submission: { count: vi.fn() }, user: { findUnique: vi.fn() },
} }));
vi.mock("@/lib/services/grading.service", () => ({ gradeShortAnswer: vi.fn() }));
import { prisma } from "@/lib/db/prisma";
import { gradeShortAnswer } from "@/lib/services/grading.service";
import { nextQuizQuestion, checkQuizAttemptAnswer } from "@/lib/services/quiz-attempt.service";
const task = { id: "task", taskName: "测验", taskType: "quiz", quizConfig: { mode: "adaptive", maxQuestions: 1, startDifficulty: 5, difficultyStep: 1 }, quizQuestions: [
  { id: "q1", prompt: "题一", type: "single_choice", points: 1, difficulty: 3, knowledgeTagIds: ["风险"], options: [{ id: "A", text: "选项" }], correctOptionIds: ["A"] },
  { id: "q2", prompt: "题二", type: "single_choice", points: 1, difficulty: 3, knowledgeTagIds: ["风险"], options: [{ id: "A", text: "选项" }], correctOptionIds: ["A"] },
] };
let attempt: { id: string; studentId: string; taskInstanceId: string; taskSnapshot: typeof task; issuedQuestionIds: string[]; answers: Array<{ questionId: string; correct: boolean; selectedOptionIds?: string[]; textAnswer?: string; ungraded?: boolean; retry?: boolean; grade?: object }>; completedAt: Date | null; createdAt: Date; taskInstance: { createdBy: string } };
const fn = (value: unknown) => value as ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.clearAllMocks();
  attempt = { id: "attempt", studentId: "student", taskInstanceId: "instance", taskSnapshot: structuredClone(task), issuedQuestionIds: [], answers: [], completedAt: null, createdAt: new Date(), taskInstance: { createdBy: "teacher" } };
  fn(prisma.$transaction).mockImplementation(async (callback: (tx: unknown) => unknown) => callback(prisma));
  fn(prisma.taskInstance.findUnique).mockResolvedValue({ id: "instance", taskId: "task", taskSnapshot: task, task });
  fn(prisma.quizAttempt.findMany).mockImplementation(async () => [attempt]);
  fn(prisma.submission.count).mockResolvedValue(0);
  fn(prisma.user.findUnique).mockResolvedValue({ role: "student" });
  fn(prisma.quizAttempt.findUnique).mockImplementation(async () => ({ ...attempt })); // 和真数据库一样，读到的是当时的一份
  fn(prisma.quizAttempt.update).mockImplementation(async ({ data }: { data: { issuedQuestionIds?: { push: string } | string[]; answers?: typeof attempt.answers; completedAt?: Date | null; createdAt?: Date } }) => {
    if (Array.isArray(data.issuedQuestionIds)) attempt.issuedQuestionIds = data.issuedQuestionIds;
    else if (data.issuedQuestionIds) attempt.issuedQuestionIds.push(data.issuedQuestionIds.push);
    if (data.createdAt) attempt.createdAt = data.createdAt;
    if (data.answers) attempt.answers = data.answers;
    if (data.completedAt !== undefined) attempt.completedAt = data.completedAt;
    return attempt;
  });
});
describe("server-issued adaptive attempt", () => {
  it("persists the issued question and repeats it on a lost response without revealing the answer", async () => {
    const first = await nextQuizQuestion("task", "instance", "student");
    const retry = await nextQuizQuestion("task", "instance", "student", "attempt");
    expect(first).toMatchObject({ attemptId: "attempt", done: false, nextQuestion: { id: "q1" } });
    expect(retry).toEqual(first); expect(attempt.issuedQuestionIds).toEqual(["q1"]);
    expect(JSON.stringify(first)).not.toContain("correctOptionIds");
  });
  it("rejects checking a question that was never issued, even in the same bank", async () => {
    attempt.issuedQuestionIds = ["q1"];
    await expect(checkQuizAttemptAnswer("attempt", "instance", "student", "q2", { selectedOptionIds: ["A"] })).rejects.toThrow("FORBIDDEN");
    expect(prisma.quizAttempt.update).not.toHaveBeenCalled();
  });
  it("an initial wrong answer is immutable after the feedback reveals the right one", async () => {
    attempt.issuedQuestionIds = ["q1"];
    expect(await checkQuizAttemptAnswer("attempt", "instance", "student", "q1", { selectedOptionIds: ["B"] })).toMatchObject({ correct: false });
    expect(await checkQuizAttemptAnswer("attempt", "instance", "student", "q1", { selectedOptionIds: ["A"] })).toMatchObject({ correct: false });
    expect(attempt.answers).toHaveLength(1); expect(attempt.answers[0].selectedOptionIds).toEqual(["B"]);
    const completed = await nextQuizQuestion("task", "instance", "student", "attempt");
    expect(completed).toMatchObject({ done: true, masteryReport: { correctCount: 0, totalQuestions: 1 } });
    expect(attempt.completedAt).toBeInstanceOf(Date);
  });
  it("判断题的标准答案写成 true、选项是 A/B 时，选对也算对", async () => {
    attempt.issuedQuestionIds = ["q1"];
    Object.assign(attempt.taskSnapshot.quizQuestions[0], { type: "true_false", options: [{ id: "A", text: "正确" }, { id: "B", text: "错误" }], correctOptionIds: ["true"] });
    expect(await checkQuizAttemptAnswer("attempt", "instance", "student", "q1", { selectedOptionIds: ["A"] })).toMatchObject({ correct: true });
  });
  it("starts over when the teacher deleted the submission of the attempt this browser still remembers", async () => {
    const used = { ...attempt, id: "used", completedAt: new Date(), submission: { deletedAt: new Date() } };
    fn(prisma.quizAttempt.findUnique).mockResolvedValue(used);
    fn(prisma.quizAttempt.findMany).mockResolvedValue([]);
    fn(prisma.quizAttempt.create).mockImplementation(async () => attempt);
    expect(await nextQuizQuestion("task", "instance", "student", "used")).toMatchObject({ attemptId: "attempt", done: false });
    used.submission.deletedAt = null as never;
    expect(await nextQuizQuestion("task", "instance", "student", "used")).toMatchObject({ attemptId: "used", done: true });
    await expect(nextQuizQuestion("task", "instance", "other", "used")).rejects.toThrow("FORBIDDEN");
    fn(prisma.quizAttempt.findUnique).mockResolvedValue(null);
    await expect(nextQuizQuestion("task", "instance", "student", "gone")).rejects.toThrow("QUIZ_ATTEMPT_NOT_FOUND");
  });
  it("限时的自适应测验告诉学生还剩多久；到点再过 30 秒就结束", async () => {
    vi.useFakeTimers();
    try {
      const start = new Date("2026-12-23T08:00:00Z");
      const timed = Object.assign(attempt, { createdAt: start });
      Object.assign(timed.taskSnapshot.quizConfig, { timeLimitMinutes: 10 });
      vi.setSystemTime(new Date(start.getTime() + 4 * 60_000));
      expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ done: false, secondsLeft: 360 });
      vi.setSystemTime(new Date(start.getTime() + 10 * 60_000 + 20_000));
      expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ done: false, secondsLeft: -20 });
      vi.setSystemTime(new Date(start.getTime() + 10 * 60_000 + 31_000));
      expect(await nextQuizQuestion("task", "instance", "student", "attempt", true)).toMatchObject({ done: true, timedOut: true, answered: 0 });
    } finally {
      vi.useRealTimers();
    }
  });
  it("到点后不再发新题，还差的题按没答算；到点前后交上来的简答题，AI 判得慢也照样收", async () => {
    vi.useFakeTimers();
    try {
      const start = new Date("2026-12-23T08:00:00Z");
      Object.assign(attempt, { createdAt: start, issuedQuestionIds: ["q1"] });
      Object.assign(attempt.taskSnapshot.quizConfig, { timeLimitMinutes: 10, maxQuestions: 2 });
      Object.assign(attempt.taskSnapshot.quizQuestions[0], { type: "short_answer", correctAnswer: "分散" });
      vi.setSystemTime(new Date(start.getTime() + 10 * 60_000 + 10_000));
      vi.mocked(gradeShortAnswer).mockImplementation(async () => {
        vi.setSystemTime(new Date(start.getTime() + 10 * 60_000 + 45_000)); // AI 用了 35 秒
        return { score: 1, maxScore: 1, correct: true, comment: "对" };
      });
      expect(await checkQuizAttemptAnswer("attempt", "instance", "student", "q1", { textAnswer: "分散投资" })).toMatchObject({ correct: true });
      expect(attempt.answers).toHaveLength(1);
      vi.setSystemTime(new Date(start.getTime() + 10 * 60_000 + 15_000));
      expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ done: true });
      expect(attempt.issuedQuestionIds).toEqual(["q1", "q2"]);
      await expect(checkQuizAttemptAnswer("attempt", "instance", "student", "q1", { textAnswer: "再交一次" })).rejects.toThrow("QUIZ_ATTEMPT_COMPLETE");
    } finally {
      vi.useRealTimers();
    }
  });
  it("到点交上来、AI 又没判成的简答题先存着，交卷批改时再判；还有时间就让学生重试", async () => {
    vi.useFakeTimers();
    try {
      const start = new Date("2026-12-23T08:00:00Z");
      Object.assign(attempt, { createdAt: start, issuedQuestionIds: ["q1"] });
      Object.assign(attempt.taskSnapshot.quizConfig, { timeLimitMinutes: 10, maxQuestions: 2 });
      Object.assign(attempt.taskSnapshot.quizQuestions[0], { type: "short_answer", correctAnswer: "分散" });
      vi.mocked(gradeShortAnswer).mockRejectedValue(new Error("AI_DOWN"));
      vi.setSystemTime(new Date(start.getTime() + 5 * 60_000));
      await expect(checkQuizAttemptAnswer("attempt", "instance", "student", "q1", { textAnswer: "分散" })).rejects.toThrow("AI_DOWN");
      // 刷新页面还是这一题，写过的还在，不算答完
      expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ done: false, nextQuestion: { id: "q1", savedAnswer: "分散" }, progress: { answered: 0 } });
      expect(attempt.issuedQuestionIds).toEqual(["q1"]);
      // 改了没再点、到点自动送来的：换成改过的
      vi.setSystemTime(new Date(start.getTime() + 10 * 60_000 + 1000));
      await checkQuizAttemptAnswer("attempt", "instance", "student", "q1", { textAnswer: "分散投资" });
      expect(attempt.answers).toEqual([{ questionId: "q1", textAnswer: "分散投资", correct: false, ungraded: true }]);
      expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ done: true, timedOut: true, masteryReport: { totalQuestions: 0 } });
    } finally {
      vi.useRealTimers();
    }
  });
  describe("限时的简答题先存下再判", () => {
    const start = new Date("2026-12-23T08:00:00Z");
    const at = (seconds: number) => vi.setSystemTime(new Date(start.getTime() + 10 * 60_000 + seconds * 1000));
    const right = { score: 1, maxScore: 1, correct: true, comment: "对" };
    const check = (textAnswer: string) => checkQuizAttemptAnswer("attempt", "instance", "student", "q1", { textAnswer });
    /** AI 判到一半时发生 during，再给出结果 */
    const judging = (during: () => unknown, result: () => typeof right = () => right) => vi.mocked(gradeShortAnswer).mockImplementationOnce(async () => { await during(); return result(); });
    beforeEach(() => {
      vi.useFakeTimers();
      Object.assign(attempt, { createdAt: start, issuedQuestionIds: ["q1"] });
      Object.assign(attempt.taskSnapshot.quizConfig, { timeLimitMinutes: 10, maxQuestions: 2 });
      Object.assign(attempt.taskSnapshot.quizQuestions[0], { type: "short_answer", correctAnswer: "分散" });
      return () => { vi.useRealTimers(); };
    });
    it("按时交的，判的时候另一个页面到点结束了测验：答案还在，交卷批改时再判", async () => {
      at(-5);
      judging(async () => {
        at(32);
        expect(await nextQuizQuestion("task", "instance", "student", "attempt", true)).toMatchObject({ done: true, timedOut: true, answered: 1 });
      });
      await expect(check("分散投资")).rejects.toThrow("QUIZ_ATTEMPT_COMPLETE");
      expect(attempt.answers).toEqual([{ questionId: "q1", textAnswer: "分散投资", correct: false, ungraded: true }]);
    });
    it("判的时候刷新页面，不跳到下一题；判完补上分，一题只留一份", async () => {
      at(-60);
      judging(async () => expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ done: false, nextQuestion: { id: "q1", savedAnswer: "分散投资" } }));
      expect(await check("分散投资")).toEqual({ correct: true });
      expect(attempt.answers).toEqual([{ questionId: "q1", textAnswer: "分散投资", correct: true, grade: right }]);
      expect(await check("改一改")).toEqual({ correct: true }); // 判过就不能改了
      expect(attempt.answers).toHaveLength(1);
      expect(gradeShortAnswer).toHaveBeenCalledTimes(1);
    });
    it("判的时候改了重交：先回来的旧分不安到新答案上", async () => {
      at(-60);
      judging(async () => { judging(() => {}, () => { throw new Error("AI_DOWN"); }); await expect(check("分散投资")).rejects.toThrow("AI_DOWN"); });
      expect(await check("初稿")).toEqual({ correct: false });
      expect(attempt.answers).toEqual([{ questionId: "q1", textAnswer: "分散投资", correct: false, ungraded: true, retry: true }]);
    });
    it("到点后别的页面自动送来的旧草稿，不换掉正在判的那份", async () => {
      at(-1);
      judging(async () => { at(1); expect(await check("旧草稿")).toEqual({ correct: false }); });
      expect(await check("分散投资")).toEqual({ correct: true });
      expect(attempt.answers).toMatchObject([{ textAnswer: "分散投资", correct: true }]);
      expect(gradeShortAnswer).toHaveBeenCalledTimes(1);
    });
    it("判的时候这次作答被清空重来：旧分不写进新的一次", async () => {
      at(-5);
      judging(() => Object.assign(attempt, { createdAt: new Date(start.getTime() + 11 * 60_000), answers: [], issuedQuestionIds: ["q1"] }));
      await expect(check("分散投资")).rejects.toThrow("QUIZ_ATTEMPT_COMPLETE");
      expect(attempt.answers).toEqual([]);
    });
    it("不限时的照旧：没判成就不存", async () => {
      Object.assign(attempt.taskSnapshot.quizConfig, { timeLimitMinutes: null });
      judging(() => expect(attempt.answers).toEqual([]), () => { throw new Error("AI_DOWN"); });
      await expect(check("分散投资")).rejects.toThrow("AI_DOWN");
      expect(attempt.answers).toEqual([]);
    });
  });
  it("提前答完：告诉页面还剩多久，页面到时间才能自动交", async () => {
    Object.assign(attempt.taskSnapshot.quizConfig, { timeLimitMinutes: 10 });
    Object.assign(attempt, { createdAt: new Date(Date.now() - 4 * 60_000), issuedQuestionIds: ["q1"], answers: [{ questionId: "q1", correct: true }] });
    expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ done: true, timedOut: false, secondsLeft: 360, handedInBefore: false, answered: 1 });
    // 作业先截止：提前半分钟交，早就答完的不会被算成迟交；已经过了截止时间的照旧按测验的时间
    const due = (seconds: number) => fn(prisma.taskInstance.findUnique).mockResolvedValue({ id: "instance", taskId: "task", taskSnapshot: attempt.taskSnapshot, task, dueAt: new Date(Date.now() + seconds * 1000) });
    for (const [seconds, left] of [[120, 90], [10, 0], [3600, 360], [-60, 360]]) {
      due(seconds);
      expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ timedOut: false, secondsLeft: left, pastDue: seconds < 0 });
    }
  });
  it("点进来看一眼、没答就过了时间的那次清空重来，不留下一堆没交的，也不算次数；以前交没交过都一样", async () => {
    Object.assign(attempt.taskSnapshot.quizConfig, { timeLimitMinutes: 10 });
    const timed = structuredClone(attempt.taskSnapshot);
    fn(prisma.taskInstance.findUnique).mockResolvedValue({ id: "instance", taskId: "task", attemptsAllowed: 2, taskSnapshot: timed, task: timed });
    const leave = () => Object.assign(attempt, { createdAt: new Date(Date.now() - 60 * 60_000), issuedQuestionIds: ["q1"], completedAt: null });
    for (const before of [0, 1]) for (const remembered of [undefined, "attempt"]) { // 浏览器还记着那次的编号也一样
      fn(prisma.submission.count).mockResolvedValue(before);
      leave();
      const again = await nextQuizQuestion("task", "instance", "student", remembered);
      expect(again).toMatchObject({ attemptId: "attempt", done: false, handedInBefore: before === 1 });
      expect(again.secondsLeft).toBeGreaterThan(590);
    }
    expect(prisma.quizAttempt.create).not.toHaveBeenCalled();
    // 页面一直开着、刚好到点：照常结束，不从头倒数
    leave();
    expect(await nextQuizQuestion("task", "instance", "student", "attempt", true)).toMatchObject({ done: true, timedOut: true, handedInBefore: true, answered: 0 });
    leave();
    fn(prisma.submission.count).mockResolvedValue(2);
    await expect(nextQuizQuestion("task", "instance", "student")).rejects.toThrow("MAX_ATTEMPTS_REACHED");
  });
  it("交过一份、又答了几题没交就走：再打开时告诉页面以前交过，页面不会自动交", async () => {
    Object.assign(attempt.taskSnapshot.quizConfig, { timeLimitMinutes: 10 });
    Object.assign(attempt, { createdAt: new Date(Date.now() - 60 * 60_000), issuedQuestionIds: ["q1"], answers: [{ questionId: "q1", correct: false, selectedOptionIds: ["B"] }] });
    fn(prisma.submission.count).mockResolvedValue(1);
    expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ done: true, timedOut: true, handedIn: false, handedInBefore: true, answered: 1 });
    // 回执丢了再打开：交过的就是这一次，告诉页面已经交上了
    Object.assign(attempt, { submission: { deletedAt: null } });
    expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ done: true, handedIn: true, handedInBefore: false });
    fn(prisma.submission.count).mockResolvedValue(2); // 第二次交卷时丢的回执也一样
    expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ done: true, handedIn: true, handedInBefore: true });
  });
  it("老师预览过了时间，再打开能重新预览", async () => {
    Object.assign(attempt.taskSnapshot.quizConfig, { timeLimitMinutes: 10 });
    Object.assign(attempt, { createdAt: new Date(Date.now() - 60 * 60_000), issuedQuestionIds: ["q1"], answers: [{ questionId: "q1", correct: true }] });
    fn(prisma.user.findUnique).mockResolvedValue({ role: "teacher" });
    expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ done: false });
    expect(attempt.answers).toEqual([]);
  });
  it("不限时就不显示倒计时", async () => {
    expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ secondsLeft: null });
  });
  it("does not accept another user's attempt or a fixed exam attempt", async () => {
    attempt.issuedQuestionIds = ["q1"];
    await expect(checkQuizAttemptAnswer("attempt", "instance", "other", "q1", { selectedOptionIds: ["A"] })).rejects.toThrow("FORBIDDEN");
    attempt.taskSnapshot.quizConfig.mode = "fixed";
    await expect(checkQuizAttemptAnswer("attempt", "instance", "student", "q1", { selectedOptionIds: ["A"] })).rejects.toThrow("MODE_NOT_ADAPTIVE");
  });
});

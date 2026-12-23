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
let attempt: { id: string; studentId: string; taskInstanceId: string; taskSnapshot: typeof task; issuedQuestionIds: string[]; answers: Array<{ questionId: string; correct: boolean; selectedOptionIds?: string[] }>; completedAt: Date | null; taskInstance: { createdBy: string } };
const fn = (value: unknown) => value as ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.clearAllMocks();
  attempt = { id: "attempt", studentId: "student", taskInstanceId: "instance", taskSnapshot: structuredClone(task), issuedQuestionIds: [], answers: [], completedAt: null, taskInstance: { createdBy: "teacher" } };
  fn(prisma.$transaction).mockImplementation(async (callback: (tx: unknown) => unknown) => callback(prisma));
  fn(prisma.taskInstance.findUnique).mockResolvedValue({ id: "instance", taskId: "task", taskSnapshot: task, task });
  fn(prisma.quizAttempt.findMany).mockImplementation(async () => [attempt]);
  fn(prisma.submission.count).mockResolvedValue(0);
  fn(prisma.user.findUnique).mockResolvedValue({ role: "student" });
  fn(prisma.quizAttempt.findUnique).mockImplementation(async () => attempt);
  fn(prisma.quizAttempt.update).mockImplementation(async ({ data }: { data: { issuedQuestionIds?: { push: string } | string[]; answers?: typeof attempt.answers; completedAt?: Date | null; createdAt?: Date } }) => {
    if (Array.isArray(data.issuedQuestionIds)) attempt.issuedQuestionIds = data.issuedQuestionIds;
    else if (data.issuedQuestionIds) attempt.issuedQuestionIds.push(data.issuedQuestionIds.push);
    if (data.createdAt) Object.assign(attempt, { createdAt: data.createdAt });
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
      expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ done: true });
    } finally {
      vi.useRealTimers();
    }
  });
  it("到点后不再发新题；到点前后交上来的简答题，AI 判得慢也照样收", async () => {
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
      expect(attempt.issuedQuestionIds).toEqual(["q1"]);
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
      await expect(checkQuizAttemptAnswer("attempt", "instance", "student", "q1", { textAnswer: "分散投资" })).rejects.toThrow("AI_DOWN");
      expect(attempt.answers).toEqual([]);
      vi.setSystemTime(new Date(start.getTime() + 10 * 60_000 + 1000));
      await checkQuizAttemptAnswer("attempt", "instance", "student", "q1", { textAnswer: "分散投资" });
      expect(attempt.answers).toEqual([{ questionId: "q1", textAnswer: "分散投资", correct: false, ungraded: true }]);
      expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ done: true, timedOut: true, masteryReport: { totalQuestions: 0 } });
    } finally {
      vi.useRealTimers();
    }
  });
  it("交过以后又点进来看一眼、没答就过了时间的那次清空重来，不留下一堆没交的，也不算次数", async () => {
    Object.assign(attempt.taskSnapshot.quizConfig, { timeLimitMinutes: 10 });
    const timed = structuredClone(attempt.taskSnapshot);
    fn(prisma.taskInstance.findUnique).mockResolvedValue({ id: "instance", taskId: "task", attemptsAllowed: 2, taskSnapshot: timed, task: timed });
    const leave = () => Object.assign(attempt, { createdAt: new Date(Date.now() - 60 * 60_000), issuedQuestionIds: ["q1"], completedAt: null });
    // 第一次作答就超时的：不能重来，到时间就交
    leave();
    expect(await nextQuizQuestion("task", "instance", "student")).toMatchObject({ done: true, timedOut: true, handedInBefore: false, answered: 0 });
    fn(prisma.submission.count).mockResolvedValue(1);
    for (const remembered of [undefined, "attempt"]) { // 浏览器还记着那次的编号也一样
      leave();
      const again = await nextQuizQuestion("task", "instance", "student", remembered);
      expect(again).toMatchObject({ attemptId: "attempt", done: false, handedInBefore: true });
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
    expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ done: true, timedOut: true, handedInBefore: true, answered: 1 });
    // 回执丢了再打开：交过的就是这一次，照常取回那份
    Object.assign(attempt, { submission: { deletedAt: null } });
    expect(await nextQuizQuestion("task", "instance", "student", "attempt")).toMatchObject({ done: true, handedInBefore: false });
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

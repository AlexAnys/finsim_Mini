import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    taskInstance: { findUnique: vi.fn() },
    submission: { findFirst: vi.fn(), count: vi.fn() },
    studentGroupMember: { findFirst: vi.fn() },
    studentGroup: { count: vi.fn() },
    quizAttempt: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), count: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));

import { prisma } from "@/lib/db/prisma";
import { assertGroupsInClass, isStudentInInstanceGroups, studentInstanceFilter } from "@/lib/auth/instance-groups";
import { assertTaskInstanceReadable } from "@/lib/auth/resource-access";
import { stripSubmissionForStudent } from "@/lib/services/submission.service";
import { checkQuizAttemptAnswer, nextQuizQuestion } from "@/lib/services/quiz-attempt.service";

const mk = (fn: unknown) => fn as ReturnType<typeof vi.fn>;
const student = { id: "s1", role: "student", classId: "class-A" };

beforeEach(() => {
  vi.clearAllMocks();
  mk(prisma.$transaction).mockImplementation(async (callback: (tx: unknown) => unknown) => callback(prisma));
  mk(prisma.user.findUnique).mockResolvedValue({ role: "student" });
});

describe("小组任务：只有组里的学生能看到和作答", () => {
  it("任务没限定小组（空数组或老数据 NULL）时全班都算，不查库", async () => {
    expect(await isStudentInInstanceGroups([], "s1")).toBe(true);
    expect(await isStudentInInstanceGroups(null, "s1")).toBe(true);
    expect(prisma.studentGroupMember.findFirst).not.toHaveBeenCalled();
  });

  it("按小组成员关系判断", async () => {
    mk(prisma.studentGroupMember.findFirst).mockResolvedValueOnce({ groupId: "g1" }).mockResolvedValueOnce(null);
    expect(await isStudentInInstanceGroups(["g1"], "s1")).toBe(true);
    expect(await isStudentInInstanceGroups(["g2"], "s1")).toBe(false);
  });

  it("老师选的小组必须都属于这个班", async () => {
    mk(prisma.studentGroup.count).mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    await expect(assertGroupsInClass(["g1", "g2"], "class-A")).resolves.toBeUndefined();
    await expect(assertGroupsInClass(["g1", "g-other-class"], "class-A")).rejects.toThrow("FORBIDDEN");
    await expect(assertGroupsInClass(undefined, "class-A")).resolves.toBeUndefined();
    expect(prisma.studentGroup.count).toHaveBeenCalledTimes(2);
  });

  it("学生列表过滤条件排除查到的受限任务", async () => {
    mk(prisma.$queryRaw).mockResolvedValue([{ id: "ti-other-group" }]);
    expect(await studentInstanceFilter("s1", "class-A")).toEqual({ id: { notIn: ["ti-other-group"] } });
  });

  const groupTask = { classId: "class-A", courseId: "c1", createdBy: "t1", status: "published", groupIds: ["g1"], course: { deletedAt: null } };

  it("不在组里、也没交过的学生打不开任务", async () => {
    mk(prisma.taskInstance.findUnique).mockResolvedValue(groupTask);
    mk(prisma.studentGroupMember.findFirst).mockResolvedValue(null);
    mk(prisma.submission.findFirst).mockResolvedValue(null);
    await expect(assertTaskInstanceReadable("ti-1", student)).rejects.toThrow("FORBIDDEN");
  });

  it("换组前交过的学生仍能查看自己的作答，但不能开始新作答", async () => {
    mk(prisma.taskInstance.findUnique).mockResolvedValue(groupTask);
    mk(prisma.studentGroupMember.findFirst).mockResolvedValue(null);
    mk(prisma.submission.findFirst).mockResolvedValue({ id: "sub-1" });
    await expect(assertTaskInstanceReadable("ti-1", student)).resolves.toBeUndefined();
    await expect(assertTaskInstanceReadable("ti-1", student, { newWork: true })).rejects.toThrow("FORBIDDEN");
  });

  it("组里的学生正常作答", async () => {
    mk(prisma.taskInstance.findUnique).mockResolvedValue(groupTask);
    mk(prisma.studentGroupMember.findFirst).mockResolvedValue({ groupId: "g1" });
    await expect(assertTaskInstanceReadable("ti-1", student, { newWork: true })).resolves.toBeUndefined();
    expect(prisma.submission.findFirst).not.toHaveBeenCalled();
  });
});

describe("老师关了「显示正确答案」：成绩公布后也不给学生看答案", () => {
  const released = (showCorrectAnswer: boolean) => ({
    status: "graded",
    releasedAt: new Date("2026-12-01T00:00:00Z"),
    taskSnapshot: { quizConfig: { showCorrectAnswer } },
    quizSubmission: {
      answers: [],
      evaluation: { quizBreakdown: [{ questionId: "q1", comment: "正确答案: A" }, { questionId: "q2", comment: "回答正确" }] },
    },
  });

  it("关闭时把「正确答案」换成「回答有误」，且不改动原对象", () => {
    const input = released(false);
    const view = stripSubmissionForStudent(input) as unknown as ReturnType<typeof released>;
    expect(view.quizSubmission.evaluation.quizBreakdown.map((item) => item.comment)).toEqual(["回答有误", "回答正确"]);
    expect(input.quizSubmission.evaluation.quizBreakdown[0].comment).toBe("正确答案: A");
  });

  it("开启时照常显示", () => {
    const view = stripSubmissionForStudent(released(true)) as unknown as ReturnType<typeof released>;
    expect(view.quizSubmission.evaluation.quizBreakdown[0].comment).toBe("正确答案: A");
  });
});

describe("自适应测验：答案、次数、小组都在服务器端把关", () => {
  const quiz = (showCorrectAnswer: boolean) => ({
    id: "task", taskName: "测验", taskType: "quiz",
    quizConfig: { mode: "adaptive", maxQuestions: 2, startDifficulty: 5, difficultyStep: 1, showCorrectAnswer },
    quizQuestions: [{ id: "q1", prompt: "题一", type: "single_choice", points: 1, difficulty: 3, knowledgeTagIds: [], options: [{ id: "A", text: "对" }, { id: "B", text: "错" }], correctOptionIds: ["A"] }],
  });
  const attempt = (showCorrectAnswer: boolean) => ({
    id: "attempt", studentId: "s1", taskInstanceId: "instance", taskSnapshot: quiz(showCorrectAnswer),
    issuedQuestionIds: ["q1"], answers: [], completedAt: null, createdAt: new Date(), taskInstance: { createdBy: "t1" },
  });

  it("老师没开「显示正确答案」时，判题结果不带正确选项", async () => {
    mk(prisma.quizAttempt.findUnique).mockResolvedValue(attempt(false));
    mk(prisma.quizAttempt.update).mockResolvedValue({});
    const result = await checkQuizAttemptAnswer("attempt", "instance", "s1", "q1", { selectedOptionIds: ["B"] });
    expect(result).toEqual({ correct: false });
  });

  it("开了才带正确选项", async () => {
    mk(prisma.quizAttempt.findUnique).mockResolvedValue(attempt(true));
    mk(prisma.quizAttempt.update).mockResolvedValue({});
    const result = await checkQuizAttemptAnswer("attempt", "instance", "s1", "q1", { selectedOptionIds: ["B"] });
    expect(result).toEqual({ correct: false, correctOptionIds: ["A"] });
  });

  it("不在组里的学生开始不了测验", async () => {
    mk(prisma.taskInstance.findUnique).mockResolvedValue({ id: "instance", taskId: "task", groupIds: ["g1"], taskSnapshot: quiz(false), task: quiz(false) });
    mk(prisma.studentGroupMember.findFirst).mockResolvedValue(null);
    await expect(nextQuizQuestion("task", "instance", "s1")).rejects.toThrow("FORBIDDEN");
    expect(prisma.quizAttempt.create).not.toHaveBeenCalled();
  });

  it("用完允许次数后不能再开新的一次", async () => {
    mk(prisma.taskInstance.findUnique).mockResolvedValue({ id: "instance", taskId: "task", groupIds: [], attemptsAllowed: 1, taskSnapshot: quiz(false), task: quiz(false) });
    mk(prisma.submission.count).mockResolvedValue(1);
    mk(prisma.quizAttempt.count).mockResolvedValue(0);
    await expect(nextQuizQuestion("task", "instance", "s1")).rejects.toThrow("MAX_ATTEMPTS_REACHED");
    expect(prisma.quizAttempt.create).not.toHaveBeenCalled();
  });

  it("答完没点交卷、换了设备再打开：接上那次作答去交卷，不算用完次数", async () => {
    mk(prisma.taskInstance.findUnique).mockResolvedValue({ id: "instance", taskId: "task", groupIds: [], attemptsAllowed: 1, taskSnapshot: quiz(false), task: quiz(false) });
    const finished = { ...attempt(false), answers: [{ questionId: "q1", selectedOptionIds: ["A"], correct: true }], completedAt: new Date() };
    mk(prisma.quizAttempt.findFirst).mockResolvedValue(finished);
    mk(prisma.quizAttempt.update).mockResolvedValue({});
    const out = await nextQuizQuestion("task", "instance", "s1");
    expect(out).toMatchObject({ attemptId: "attempt", done: true });
    expect(mk(prisma.quizAttempt.findFirst).mock.calls[0][0].where).toMatchObject({ studentId: "s1", taskInstanceId: "instance", submission: null });
    expect(prisma.quizAttempt.count).not.toHaveBeenCalled();
    expect(prisma.quizAttempt.create).not.toHaveBeenCalled();
  });

  it("老师以学生视角预览小组任务的测验，不受分组和次数限制", async () => {
    mk(prisma.user.findUnique).mockResolvedValue({ role: "teacher" });
    mk(prisma.taskInstance.findUnique).mockResolvedValue({ id: "instance", taskId: "task", groupIds: ["g1"], attemptsAllowed: 1, taskSnapshot: quiz(false), task: quiz(false) });
    mk(prisma.quizAttempt.findFirst).mockResolvedValue(null);
    mk(prisma.quizAttempt.count).mockResolvedValue(5);
    mk(prisma.quizAttempt.create).mockResolvedValue({ ...attempt(false), studentId: "t1", issuedQuestionIds: [], answers: [] });
    mk(prisma.quizAttempt.update).mockResolvedValue({});
    const out = await nextQuizQuestion("task", "instance", "t1");
    expect(out.done).toBe(false);
    expect(prisma.studentGroupMember.findFirst).not.toHaveBeenCalled();
  });

  it("超过时限后不再判题", async () => {
    const late = { ...attempt(true), createdAt: new Date(Date.now() - 31 * 60_000) };
    late.taskSnapshot.quizConfig = { ...late.taskSnapshot.quizConfig, timeLimitMinutes: 30 } as typeof late.taskSnapshot.quizConfig;
    mk(prisma.quizAttempt.findUnique).mockResolvedValue(late);
    await expect(checkQuizAttemptAnswer("attempt", "instance", "s1", "q1", { selectedOptionIds: ["A"] })).rejects.toThrow("QUIZ_ATTEMPT_COMPLETE");
  });
});

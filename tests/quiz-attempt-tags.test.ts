import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 自适应测验的知识点标签是发布以后 AI 才打好的，发布时冻结的卷子里是空的。
 * 这里守住：学生新开一次作答时标签补进卷子（题目内容仍是发布时那一版）、已经开始的作答不动、
 * 不提前结束、答完看到的诊断和交卷后存下的是同一份、标签不随题目发给学生。
 */
vi.mock("@/lib/db/prisma", () => ({ prisma: {
  $queryRaw: vi.fn(), $transaction: vi.fn(), taskInstance: { findUnique: vi.fn() }, user: { findUnique: vi.fn() },
  quizAttempt: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), count: vi.fn() },
  submission: { findUnique: vi.fn(), create: vi.fn(), count: vi.fn() },
  quizSubmission: { create: vi.fn() }, asyncJob: { create: vi.fn(), findFirst: vi.fn() },
} }));
vi.mock("@/lib/services/async-job.service", () => ({ scheduleAsyncJob: vi.fn() }));
vi.mock("@/lib/services/usage.service", () => ({ recordUsage: vi.fn(async () => {}) }));

import { prisma } from "@/lib/db/prisma";
import { checkQuizAttemptAnswer, nextQuizQuestion } from "@/lib/services/quiz-attempt.service";
import { createSubmission } from "@/lib/services/submission.service";

const fn = (value: unknown) => value as ReturnType<typeof vi.fn>;
const TAGS = ["复利", "风险", "保险"];
type Question = { id: string; prompt: string; type: string; points: number; difficulty: number; knowledgeTagIds: string[]; options: Array<{ id: string; text: string }>; correctOptionIds: string[]; correctAnswer: null; explanation: string | null };
const question = (i: number, tags: string[]): Question => ({
  id: `q${i}`, prompt: `第 ${i} 题`, type: "single_choice", points: 2, difficulty: 3, knowledgeTagIds: tags,
  options: [{ id: "A", text: "对" }, { id: "B", text: "错" }], correctOptionIds: ["A"], correctAnswer: null, explanation: null,
});
/** 8 道题、3 个知识点；published 是发布时冻结的（没标签），live 是现在的（打好了标签） */
const paper = (tagged: boolean, maxQuestions = 8) => ({
  id: "task", taskName: "测验", taskType: "quiz",
  quizConfig: { mode: "adaptive", maxQuestions, startDifficulty: 3, difficultyStep: 1, showCorrectAnswer: false, timeLimitMinutes: null },
  quizQuestions: Array.from({ length: 8 }, (_, i) => question(i + 1, tagged ? [TAGS[i % 3]] : [])),
});

type Attempt = { id: string; studentId: string; taskInstanceId: string; taskSnapshot: ReturnType<typeof paper>; issuedQuestionIds: string[]; answers: Array<{ questionId: string; correct: boolean }>; completedAt: Date | null; createdAt: Date; taskInstance: { createdBy: string }; submission: null };
let attempt: Attempt | null;
let live: ReturnType<typeof paper>;
let published: ReturnType<typeof paper>;

beforeEach(() => {
  vi.resetAllMocks();
  attempt = null;
  live = paper(true);
  published = paper(false);
  fn(prisma.$transaction).mockImplementation(async (callback: (tx: unknown) => unknown) => callback(prisma));
  fn(prisma.$queryRaw).mockResolvedValue([]);
  fn(prisma.taskInstance.findUnique).mockImplementation(async () => ({
    id: "instance", taskId: "task", taskType: "quiz", status: "published", classId: "class", contentVersion: 1,
    attemptsAllowed: null, groupIds: [], course: null, dueAt: null, taskSnapshot: published, task: live,
  }));
  fn(prisma.user.findUnique).mockResolvedValue({ role: "student", classId: "class" });
  fn(prisma.submission.count).mockResolvedValue(0);
  fn(prisma.quizAttempt.count).mockResolvedValue(0);
  fn(prisma.quizAttempt.findFirst).mockImplementation(async () => attempt);
  fn(prisma.quizAttempt.findMany).mockImplementation(async () => (attempt ? [attempt] : []));
  fn(prisma.quizAttempt.findUnique).mockImplementation(async () => attempt);
  fn(prisma.quizAttempt.create).mockImplementation(async ({ data }: { data: { taskSnapshot: ReturnType<typeof paper> } }) => {
    attempt = { id: "attempt", studentId: "student", taskInstanceId: "instance", taskSnapshot: data.taskSnapshot, issuedQuestionIds: [], answers: [], completedAt: null, createdAt: new Date(), taskInstance: { createdBy: "teacher" }, submission: null };
    return attempt;
  });
  fn(prisma.quizAttempt.update).mockImplementation(async ({ data }: { data: { issuedQuestionIds?: { push: string }; answers?: Attempt["answers"]; completedAt?: Date; taskSnapshot?: unknown } }) => {
    if (data.taskSnapshot) throw new Error("已经开始的作答，卷子不能再改");
    if (data.issuedQuestionIds) attempt!.issuedQuestionIds.push(data.issuedQuestionIds.push);
    if (data.answers) attempt!.answers = data.answers;
    if (data.completedAt) attempt!.completedAt = data.completedAt;
    return attempt;
  });
  fn(prisma.submission.create).mockResolvedValue({ id: "sub", status: "submitted" });
  fn(prisma.asyncJob.create).mockResolvedValue({ id: "job", status: "running" });
});

/** 学生把这次测验做完，每题选 pick；返回结束时看到的东西和一共答了几题 */
async function sitThrough(pick: "A" | "B") {
  const seen: unknown[] = [];
  for (let answered = 0; answered < 50; answered++) {
    const step = await nextQuizQuestion("task", "instance", "student", attempt?.id);
    seen.push(step);
    if (step.done) return { done: step, answered, seen };
    await checkQuizAttemptAnswer(step.attemptId, "instance", "student", step.nextQuestion!.id, { selectedOptionIds: [pick] });
  }
  throw new Error("一直没结束");
}

describe("学生新开一次自适应测验", () => {
  it("卷子里补上了现在的知识点标签，诊断报告按知识点分，不再只有「未分类」", async () => {
    const { done } = await sitThrough("A");
    expect(attempt!.taskSnapshot.quizQuestions.map((q) => q.knowledgeTagIds)).toEqual(live.quizQuestions.map((q) => q.knowledgeTagIds));
    expect(done.masteryReport!.knowledgePoints.map((p) => p.tag).sort()).toEqual([...TAGS].sort());
    expect(done.masteryReport!.knowledgePoints.every((p) => p.classification === "掌握")).toBe(true);
  });

  it("题目内容、答案、分值还是发布时那一版，老师没同步的改动不带进来；改过内容的题不补标签", async () => {
    live.quizQuestions[0] = { ...live.quizQuestions[0], points: 50, explanation: "后来加的解析" }; // 只改了分值和解析：标签照补
    live.quizQuestions[1] = { ...live.quizQuestions[1], prompt: "老师改过的题干", correctOptionIds: ["B"] }; // 改了内容：不补
    live.quizQuestions.splice(2, 1); // 第 3 题被删了：不补，不报错
    await nextQuizQuestion("task", "instance", "student");
    const frozen = attempt!.taskSnapshot.quizQuestions;
    expect(frozen.map((q) => ({ ...q, knowledgeTagIds: [] }))).toEqual(published.quizQuestions);
    expect(frozen.slice(0, 4).map((q) => q.knowledgeTagIds)).toEqual([["复利"], [], [], ["复利"]]);
  });

  it("发布时卷子里已经有标签的题不覆盖", async () => {
    published.quizQuestions[0].knowledgeTagIds = ["发布时的标签"];
    await nextQuizQuestion("task", "instance", "student");
    expect(attempt!.taskSnapshot.quizQuestions[0].knowledgeTagIds).toEqual(["发布时的标签"]);
    expect(attempt!.taskSnapshot.quizQuestions[1].knowledgeTagIds).toEqual(["风险"]);
  });

  it("标签还没打好（AI 慢或失败）照旧能答完，不报错，诊断里是「未分类」", async () => {
    live = paper(false);
    const { done, answered } = await sitThrough("A");
    expect(answered).toBe(8);
    expect(done.masteryReport!.knowledgePoints.map((p) => p.tag)).toEqual(["未分类"]);
  });

  it("老师改过这次布置的题目，卷子里没有标签这一项：学生照样打得开、答得完（以前直接报错，做不了）", async () => {
    published.quizQuestions = published.quizQuestions.map((q) => {
      const edited = { ...q, prompt: `改过的 ${q.prompt}` } as Partial<typeof q>;
      delete edited.knowledgeTagIds;
      return edited as typeof q;
    });
    const { done, answered } = await sitThrough("A");
    expect(answered).toBe(8);
    expect(done.masteryReport!.knowledgePoints.map((p) => p.tag)).toEqual(["未分类"]);
  });

  it("发给学生的题目里没有标签，也没有答案", async () => {
    const { seen } = await sitThrough("B");
    const questions = seen.filter((s) => !(s as { done: boolean }).done);
    expect(questions).toHaveLength(8);
    for (const s of questions) {
      expect(Object.keys((s as { nextQuestion: object }).nextQuestion).sort()).toEqual(["id", "options", "points", "prompt", "savedAnswer", "type"]);
      for (const leaked of [...TAGS, "knowledgeTagIds", "correctOptionIds"]) expect(JSON.stringify(s)).not.toContain(leaked);
    }
  });
});

describe("已经开始的作答不动", () => {
  it("以前开始、卷子里没标签的那次：接着答，卷子不改，诊断还是「未分类」", async () => {
    attempt = { id: "attempt", studentId: "student", taskInstanceId: "instance", taskSnapshot: paper(false), issuedQuestionIds: ["q1"], answers: [{ questionId: "q1", correct: true }], completedAt: null, createdAt: new Date(), taskInstance: { createdBy: "teacher" }, submission: null };
    const before = structuredClone(attempt.taskSnapshot);
    const { done } = await sitThrough("A");
    expect(prisma.quizAttempt.create).not.toHaveBeenCalled();
    expect(attempt.taskSnapshot).toEqual(before);
    expect(done.masteryReport!.knowledgePoints.map((p) => p.tag)).toEqual(["未分类"]);
  });
});

describe("答满题数才结束", () => {
  it("全答错的学生也答满 8 题（以前 3 个知识点各考 2 次、答到第 6 题就结束了）", async () => {
    const { done, answered } = await sitThrough("B");
    expect(answered).toBe(8);
    expect(done.masteryReport).toMatchObject({ totalQuestions: 8, correctCount: 0 });
    expect(done.masteryReport!.knowledgePoints.every((p) => p.classification === "薄弱")).toBe(true);
  });

  it("老师设的题数比题库少：答满设的题数", async () => {
    live = paper(true, 5);
    published = paper(false, 5);
    expect((await sitThrough("A")).answered).toBe(5);
  });

  it("题库比设的题数少：题出完就结束", async () => {
    live = paper(true, 20);
    published = paper(false, 20);
    expect((await sitThrough("A")).answered).toBe(8);
  });
});

describe("交卷", () => {
  it("交卷后存下的诊断报告，和答完时看到的是同一份，用的是同一份带标签的卷子", async () => {
    const { done } = await sitThrough("A");
    // 交卷前老师又动了标签：不影响这一次
    live.quizQuestions.forEach((q) => { q.knowledgeTagIds = ["交卷前才改的标签"]; });
    await createSubmission("student", { requestId: "request", taskId: "task", taskInstanceId: "instance", taskType: "quiz", answers: [], attemptId: "attempt" });
    const stored = fn(prisma.quizSubmission.create).mock.calls[0][0].data;
    expect(stored.evaluation.adaptiveMasteryReport).toEqual(done.masteryReport);
    const frozen = fn(prisma.submission.create).mock.calls[0][0].data.taskSnapshot as ReturnType<typeof paper>;
    expect(frozen.quizQuestions.map((q) => q.knowledgeTagIds)).toEqual(paper(true).quizQuestions.map((q) => q.knowledgeTagIds));
    expect(frozen.quizQuestions.map((q) => [q.points, q.correctOptionIds])).toEqual(published.quizQuestions.map((q) => [q.points, q.correctOptionIds]));
  });
});

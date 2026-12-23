import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    chapter: { findMany: vi.fn(), create: vi.fn() },
    section: { findMany: vi.fn(), create: vi.fn() },
    task: { findUnique: vi.fn(), update: vi.fn() },
    submission: { count: vi.fn() },
    quizQuestion: { count: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
    quizConfig: { upsert: vi.fn(), findUnique: vi.fn() },
    simulationConfig: { upsert: vi.fn() },
    scoringCriterion: { count: vi.fn() },
    $transaction: vi.fn(),
  },
}));
vi.mock("@/lib/services/server-failure-log", () => ({ isBadRequestBody: () => false, recordBlocked: vi.fn(), recordServerFailure: vi.fn() }));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn().mockResolvedValue(undefined) }));

import { Prisma } from "@prisma/client";
import { buildInitialState, buildPatchBody } from "@/components/instance-detail/snapshot-edit-sheet";
import { handleServiceError } from "@/lib/api-utils";
import { prisma } from "@/lib/db/prisma";
import { createChapter, createSection } from "@/lib/services/course.service";
import { recordServerFailure } from "@/lib/services/server-failure-log";
import { updateTask } from "@/lib/services/task.service";
import {
  buildEditedQuestionPayload,
  editedQuestionProblem,
  editedQuestions,
  optionsForType,
  questionForEdit,
  retypeQuestion,
  type EditedQuizQuestion,
} from "@/lib/utils/quiz-question-payload";
import { clearedSystemPrompt, mergeForCopy, parsePromptSections } from "@/lib/utils/task-edit-payload";
import { createTaskSchema, updateTaskInstanceSnapshotSchema, updateTaskSchema } from "@/lib/validators/task.schema";

const fn = (value: unknown) => value as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetAllMocks();
  fn(prisma.$transaction).mockImplementation(async (run: (tx: unknown) => unknown) => run(prisma));
});

describe("加章节、加小节", () => {
  const chapter = { courseId: "c", title: "新章", createdBy: "t" };

  it("页面给的序号已经有人占了，就排到最后，不报错", async () => {
    // 删过第一章、或从大纲导入时从 1 开始编号：页面按「现有几章」给序号，会撞上
    fn(prisma.chapter.findMany).mockResolvedValue([{ order: 1 }, { order: 2 }]);
    await createChapter({ ...chapter, order: 2 });
    expect(fn(prisma.chapter.create).mock.calls[0][0].data.order).toBe(3);
  });

  it("删过中间的小节，新加的仍排在最后，不插到老的前面", async () => {
    fn(prisma.section.findMany).mockResolvedValue([{ order: 0 }, { order: 1 }, { order: 4 }]);
    await createSection({ ...chapter, chapterId: "ch", order: 3 });
    expect(fn(prisma.section.create).mock.calls[0][0].data.order).toBe(5);
  });

  it("第一个从 0 开始", async () => {
    fn(prisma.section.findMany).mockResolvedValue([]);
    await createSection({ ...chapter, chapterId: "ch", order: 0 });
    expect(fn(prisma.section.create).mock.calls[0][0].data.order).toBe(0);
  });

  it("两个人同时加，提示刷新，不是服务器错误；照样记进故障记录", async () => {
    const dup = new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "test" });
    const res = handleServiceError(dup, { user: { id: "t", role: "teacher" } });
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toContain("刷新页面");
    expect(recordServerFailure).toHaveBeenCalledWith(dup, { user: { id: "t", role: "teacher" } });
  });
});

describe("改已建好的任务", () => {
  it("没写对话要求的模拟任务能保存；清空的字段真的清掉", () => {
    const parsed = updateTaskSchema.safeParse({
      requirements: null,
      simulationConfig: { scenario: "场景", openingLine: "你好", dialogueRequirements: null, systemPrompt: null, strictnessLevel: "MODERATE" },
      quizConfig: { mode: "fixed", timeLimitMinutes: null, showCorrectAnswer: true },
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.requirements).toBeNull();
    expect(parsed.data?.quizConfig?.timeLimitMinutes).toBeNull();
    // 没传的开关不能被悄悄改成 false
    expect(parsed.data).not.toHaveProperty("practiceEnabled");
  });

  it("清空模拟客户的三段提示，存进数据库的是空，不是「没改」", async () => {
    fn(prisma.task.findUnique).mockResolvedValue({ id: "task", creatorId: "t", taskName: "模拟", taskType: "simulation", requirements: null });
    fn(prisma.submission.count).mockResolvedValue(0);
    const save = async (systemPrompt: string | null) => {
      await updateTask("task", "t", { simulationConfig: { scenario: "场景", openingLine: "你好", strictnessLevel: "MODERATE", systemPrompt } } as Parameters<typeof updateTask>[2]);
      return fn(prisma.simulationConfig.upsert).mock.lastCall![0].update.systemPrompt;
    };
    expect(await save(null)).toBeNull();
    // 只剩旧的情绪标签说明，去掉以后也是空
    expect(await save("【情绪标签】\n在每条回复末尾附加：[MOOD: HAPPY|NEUTRAL]")).toBeNull();
    expect(await save("你是谨慎的客户")).toBe("你是谨慎的客户");
  });

  it("测验题重建时难度带过来；内容没变的题留着知识点标签，改过的清掉等重新打", async () => {
    fn(prisma.task.findUnique).mockResolvedValue({ id: "task", creatorId: "t", taskName: "测验", taskType: "quiz", requirements: null });
    fn(prisma.submission.count).mockResolvedValue(0);
    const stored = { type: "single_choice", prompt: "股票是什么", options: [{ label: "A", content: "所有权" }, { label: "B", content: "债权" }], correctOptionIds: ["A"], correctAnswer: null, difficulty: 4, knowledgeTagIds: ["股票基础"] };
    fn(prisma.quizQuestion.findMany).mockResolvedValue([{ ...stored, id: "same" }, { ...stored, id: "changed" }]);
    const sent = { type: "single_choice" as const, prompt: "股票是什么", options: [{ id: "A", text: "所有权" }, { id: "B", text: "债权" }], correctOptionIds: ["A"], points: 2 };
    await updateTask("task", "t", {
      quizQuestions: [{ ...sent, id: "same", order: 0 }, { ...sent, id: "changed", prompt: "债券久期是什么", order: 1 }, { ...sent, order: 2 }],
    } as Parameters<typeof updateTask>[2]);
    const rows = fn(prisma.quizQuestion.createMany).mock.calls[0][0].data;
    expect(rows.map((r: { difficulty?: number; knowledgeTagIds: string[] }) => [r.difficulty, r.knowledgeTagIds])).toEqual([
      [4, ["股票基础"]], [4, []], [undefined, []],
    ]);
  });

  const question: EditedQuizQuestion = {
    id: "q1", type: "single_choice", prompt: "题干", correctOptionIds: ["A"], correctAnswer: null, points: 1, explanation: "",
    options: [{ id: "A", text: "对" }, { id: "B", text: "错" }, { id: "C", text: "" }, { id: "D", text: " " }],
  };

  it("四个选项只填两个也能存，空的不发", () => {
    expect(editedQuestionProblem(question, 0)).toBeNull();
    const payload = buildEditedQuestionPayload(question, 0);
    expect(payload.options).toEqual([{ id: "A", text: "对" }, { id: "B", text: "错" }]);
    expect(updateTaskSchema.safeParse({ quizQuestions: [payload] }).success).toBe(true);
  });

  it("新加的题不带临时编号", () => {
    expect(buildEditedQuestionPayload({ ...question, id: "new-1" }, 0)).not.toHaveProperty("id");
  });

  it("没写完的题说得出是第几题、差什么", () => {
    expect(editedQuestionProblem({ ...question, prompt: " " }, 1)).toBe("第 2 题还没写题干");
    expect(editedQuestionProblem({ ...question, options: [{ id: "A", text: "对" }] }, 0)).toBe("第 1 题至少要写两个选项");
    expect(editedQuestionProblem({ ...question, correctOptionIds: ["C"] }, 0)).toBe("第 1 题还没选正确答案");
    expect(editedQuestionProblem({ ...question, correctOptionIds: ["A", "B"] }, 0)).toBe("第 1 题只能有一个正确答案");
    expect(editedQuestionProblem({ ...question, type: "multiple_choice", correctOptionIds: ["A", "B"] }, 0)).toBeNull();
  });

  it("换成判断题给「正确、错误」两个选项，换成选择题给四个空位", () => {
    expect(optionsForType("true_false", question.options!.map((o) => ({ ...o, text: "" })))).toEqual([
      { id: "A", text: "正确" }, { id: "B", text: "错误" },
    ]);
    expect(optionsForType("true_false", [{ id: "T", text: "对" }, { id: "F", text: "不对" }])).toEqual([
      { id: "T", text: "对" }, { id: "F", text: "不对" },
    ]);
    expect(optionsForType("single_choice", null)).toHaveLength(4);
  });

  it("原来填的是 A 和 C：补的空位不和它们重名；旧题里重名的，后一个自动换", () => {
    const kept = [{ id: "A", text: "对" }, { id: "C", text: "错" }];
    expect(optionsForType("single_choice", kept)!.map((o) => o.id)).toEqual(["A", "C", "B", "D"]);
    expect(optionsForType("single_choice", [...kept, { id: "C", text: "又一个" }])!.map((o) => o.id)).toEqual(["A", "C", "B", "D"]);
  });

  it("旧题没有标准答案、或答案写法对不上选项：没动过就原样存，不拦着老师改别的", () => {
    const noKey = { ...question, id: "old-1", correctOptionIds: [] };
    const oddKey = { ...question, id: "old-2", type: "true_false", options: null, correctOptionIds: ["true"] };
    const saved = [noKey, oddKey];
    const opened = saved.map(questionForEdit);
    const same = editedQuestions(opened, saved);
    expect(same.problem).toBeNull();
    expect(same.payload[0]).toMatchObject({ id: "old-1", correctOptionIds: [] });
    expect(same.payload[1]).toMatchObject({ id: "old-2", options: undefined, correctOptionIds: ["true"] });
    // 改了分值不算动过内容；改了题干就要把答案补上；新加的题照查
    expect(editedQuestions([{ ...opened[0], points: 9 }], saved)).toMatchObject({ problem: null, payload: [{ points: 9 }] });
    expect(editedQuestions([opened[1], { ...opened[0], prompt: "新题干" }], saved).problem).toBe("第 2 题还没选正确答案");
    expect(editedQuestions([{ ...opened[0], id: "new-1" }], saved).problem).toBe("第 1 题还没选正确答案");
  });

  it("旧判断题的答案写 true / false：打开就看得到原来定的是哪个，改题干不用重选", () => {
    const options = [{ id: "A", text: "正确" }, { id: "B", text: "错误" }];
    const old = { ...question, id: "old-3", type: "true_false", options, correctOptionIds: ["false"] };
    const opened = questionForEdit(old);
    expect(opened.correctOptionIds).toEqual(["B"]);
    expect(editedQuestions([opened], [old]).payload[0]).toMatchObject({ correctOptionIds: ["false"] });
    expect(editedQuestions([{ ...opened, prompt: "新题干" }], [old])).toMatchObject({ problem: null, payload: [{ prompt: "新题干", correctOptionIds: ["B"] }] });
    expect(editedQuestions([{ ...opened, correctOptionIds: ["A"] }], [old]).payload[0]).toMatchObject({ correctOptionIds: ["A"] });
    // 选择题的答案不动
    expect(questionForEdit({ ...question, correctOptionIds: ["true"] }).correctOptionIds).toEqual(["true"]);
  });

  it("多选换成单选，只留第一个正确答案，老师点得动", () => {
    const multi = { ...question, type: "multiple_choice", correctOptionIds: ["B", "A"] };
    expect(retypeQuestion(multi, "single_choice").correctOptionIds).toEqual(["B"]);
    expect(retypeQuestion(question, "multiple_choice").correctOptionIds).toEqual(["A"]);
  });

  it("模拟客户的三段都清空才清提示；看不出三段的老提示保持原样", () => {
    const prompt = "你是客户\n\n【核心人设】\n老王\n\n【禁止行为】\n不许骂人";
    expect(parsePromptSections(prompt)).toEqual({ persona: "老王", dialogueStyle: "", constraints: "不许骂人" });
    expect(clearedSystemPrompt(prompt)).toBeNull();
    expect(clearedSystemPrompt("你是一位谨慎的客户")).toBeUndefined();
  });

  it("复制成新任务：带上原来的全部设置和没保存的改动，且能通过创建校验", () => {
    const quizConfig = mergeForCopy(
      { id: "x", taskId: "t", mode: "adaptive", timeLimitMinutes: 30, showCorrectAnswer: true, maxQuestions: 6, startDifficulty: null },
      { mode: "adaptive", timeLimitMinutes: null, showCorrectAnswer: false },
    );
    expect(quizConfig).toMatchObject({ maxQuestions: 6, showCorrectAnswer: false });
    expect(quizConfig).not.toHaveProperty("timeLimitMinutes");
    const parsed = createTaskSchema.safeParse({
      taskType: "quiz", taskName: "测验 (副本)", quizConfig,
      quizQuestions: [mergeForCopy(null, buildEditedQuestionPayload(question, 0))],
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.quizConfig?.maxQuestions).toBe(6);
  });
});

describe("改已发布的设置", () => {
  it("只改限时，不会把「显示答案」关掉，也不会动别的开关", () => {
    const quiz = updateTaskInstanceSnapshotSchema.parse({ taskType: "quiz", quizConfig: { timeLimitMinutes: 20 } });
    expect(quiz).toEqual({ taskType: "quiz", quizConfig: { timeLimitMinutes: 20 } });
    const subjective = updateTaskInstanceSnapshotSchema.parse({ taskType: "subjective", subjectiveConfig: { prompt: "题目" } });
    expect(subjective).toEqual({ taskType: "subjective", subjectiveConfig: { prompt: "题目" } });
  });

  it("评分标准保留原编号，历史得分才对得上", () => {
    // 从打开编辑框（读快照）到保存走一遍：以前打开时就把编号丢了
    const criterion = { id: "c1", name: "沟通", description: "", maxPoints: 20, order: 0 };
    const opened = buildInitialState("subjective", { subjectiveConfig: { prompt: "题目", allowTextAnswer: true }, scoringCriteria: [criterion] });
    const parsed = updateTaskInstanceSnapshotSchema.parse(buildPatchBody("subjective", opened));
    expect(parsed.scoringCriteria?.[0]).toMatchObject({ id: "c1", name: "沟通" });
  });
});

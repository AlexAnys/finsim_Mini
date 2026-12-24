/**
 * 老师改班级正在用的那一份：updateTaskInstanceSnapshot 真的改了什么、没碰什么。
 * 权限另有 instance-snapshot-admin-role，「填 null 就是清空」另有 instance-snapshot-clear-semantics。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({
  prisma: { taskInstance: { findUnique: vi.fn(), update: vi.fn() }, submission: { count: vi.fn(), updateMany: vi.fn() }, course: { findUnique: vi.fn(async () => ({ createdBy: "teacher" })) }, courseTeacher: { findUnique: vi.fn() }, $transaction: vi.fn() },
}));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn(async () => {}) }));

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { logAuditEvent } from "@/lib/services/audit.service";
import { updateTaskInstanceSnapshot } from "@/lib/services/task-instance.service";
import { updateTaskInstanceSnapshotSchema } from "@/lib/validators/task.schema";

type Patch = Parameters<typeof updateTaskInstanceSnapshot>[2];
const saved = () => vi.mocked(prisma.taskInstance.update).mock.calls[0][0].data.taskSnapshot as unknown as Record<string, Record<string, unknown>[] & Record<string, unknown>>;
const publish = (taskType: string, snapshot: Record<string, unknown>, status = "draft") =>
  vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({
    id: "i1", createdBy: "teacher", courseId: "c1", taskType, status, taskSnapshot: { id: "t1", taskType, taskName: "原名", ...snapshot },
  } as never);
const save = (patch: Record<string, unknown>) => updateTaskInstanceSnapshot("i1", "teacher", patch as Patch);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.$transaction).mockResolvedValue([{ id: "i1" }, 0] as never);
});

describe("改班级正在用的那一份", () => {
  it("模拟：只改填了的那几项，其余和任务名、类型都不动", async () => {
    publish("simulation", { simulationConfig: { scenario: "旧场景", openingLine: "你好" }, scoringCriteria: [{ id: "r1", name: "沟通", maxPoints: 10 }] });
    await save({ taskType: "simulation", simulationConfig: { scenario: "新场景" }, taskName: "偷改名字", id: "t2" });
    expect(saved()).toMatchObject({
      id: "t1", taskType: "simulation", taskName: "原名",
      simulationConfig: { scenario: "新场景", openingLine: "你好" },
      scoringCriteria: [{ id: "r1", name: "沟通", maxPoints: 10 }],
    });
  });

  it("模拟：改过的开场白都记着（正在对话的学生交卷时要认）；没改就不记，老师也不能自己填", async () => {
    const history = async (config: Record<string, unknown>, patch: Record<string, unknown>) => {
      vi.mocked(prisma.taskInstance.update).mockClear();
      publish("simulation", { simulationConfig: { scenario: "s", ...config } });
      await save({ taskType: "simulation", simulationConfig: patch });
      return saved().simulationConfig;
    };
    expect(await history({ openingLine: "一" }, { openingLine: "二" })).toEqual({ scenario: "s", openingLine: "二", previousOpeningLines: ["一"] });
    expect(await history({ openingLine: "二", previousOpeningLines: ["一"] }, { openingLine: "三" })).toMatchObject({ openingLine: "三", previousOpeningLines: ["一", "二"] });
    expect(await history({ openingLine: "二", previousOpeningLines: ["一"] }, { openingLine: "一" })).toMatchObject({ previousOpeningLines: ["一", "二"] });
    expect(await history({ openingLine: "二", previousOpeningLines: ["一"] }, { openingLine: "二", scenario: "t" })).toMatchObject({ openingLine: "二", previousOpeningLines: ["一"] });
    expect(await history({ openingLine: "一" }, { scenario: "t" })).toEqual({ scenario: "t", openingLine: "一" });
    const sent = updateTaskInstanceSnapshotSchema.parse({ taskType: "simulation", simulationConfig: { previousOpeningLines: ["编的"] } });
    expect(sent).toEqual({ taskType: "simulation", simulationConfig: {} });
  });

  it("模拟：评分标准原来的行保留编号，新行补一个编号；资产分组发布以后不改", async () => {
    publish("simulation", { simulationConfig: { scenario: "s" }, scoringCriteria: [{ id: "r1", name: "沟通", maxPoints: 10 }], allocationSections: [{ id: "a1", label: "资产" }] });
    await save({ taskType: "simulation", scoringCriteria: [{ id: "r1", name: "沟通", maxPoints: 20 }, { name: "方案", maxPoints: 80 }], allocationSections: [{ label: "换掉" }] });
    expect(saved().scoringCriteria).toEqual([{ id: "r1", name: "沟通", maxPoints: 20 }, { id: expect.any(String), name: "方案", maxPoints: 80 }]);
    expect(saved().allocationSections).toEqual([{ id: "a1", label: "资产" }]);
    expect(saved().simulationConfig).toEqual({ scenario: "s" });
  });

  it("题目换了顺序、删了、加了：编号跟着原来那道题，页面看不到的难度和标签照原样留着", async () => {
    const row = (id: string, more = {}) => ({ id, type: "short_answer", prompt: `题${id}`, correctAnswer: "旧答案", explanation: "旧解析", difficulty: 4, knowledgeTagIds: ["风险"], points: 1, ...more });
    publish("quiz", { quizQuestions: [row("q1"), row("q2"), row("q3", { type: "single_choice", options: [{ id: "A", text: "对" }] })] });
    const sent = (id: string, more = {}) => ({ id, type: "short_answer", prompt: `新题${id}`, points: 2, ...more });
    await save({ taskType: "quiz", quizQuestions: [sent("q3"), { ...sent("new-1"), prompt: "加的题" }, sent("q1", { correctAnswer: null, explanation: null }), sent("q1")] });
    const [third, added, first, twice] = saved().quizQuestions;
    // 单选改成简答：原来的选项去掉，不给学生看
    expect(third).toMatchObject({ id: "q3", prompt: "新题q3", type: "short_answer", options: null, difficulty: 4, knowledgeTagIds: ["风险"], correctAnswer: "旧答案" });
    expect(added).toEqual({ id: expect.any(String), type: "short_answer", prompt: "加的题", points: 2 });
    expect(first).toMatchObject({ id: "q1", points: 2, correctAnswer: null, explanation: null, difficulty: 4, knowledgeTagIds: ["风险"] });
    // 编号不重：认不出的、出现第二次的都算新题
    expect(new Set([third, added, first, twice].map((q) => q.id)).size).toBe(4);
    expect(added.id).not.toBe("new-1");
  });

  it("任务要求能改、能清空，没传就不动", async () => {
    publish("quiz", { requirements: "旧要求", quizConfig: { mode: "fixed" } });
    for (const [patch, requirements] of [[{ requirements: "新要求" }, "新要求"], [{ requirements: null }, null], [{}, "旧要求"]] as const) {
      vi.mocked(prisma.taskInstance.update).mockClear();
      await save({ taskType: "quiz", ...patch });
      expect(saved().requirements).toBe(requirements);
    }
  });

  it("测验：改限时不动题目；换题目时新题补编号", async () => {
    publish("quiz", { quizConfig: { mode: "fixed", timeLimitMinutes: 10 }, quizQuestions: [{ id: "q1", prompt: "旧题" }] });
    await save({ taskType: "quiz", quizConfig: { timeLimitMinutes: 20 } });
    expect(saved()).toMatchObject({ quizConfig: { mode: "fixed", timeLimitMinutes: 20 }, quizQuestions: [{ id: "q1", prompt: "旧题" }] });

    vi.mocked(prisma.taskInstance.update).mockClear();
    await save({ taskType: "quiz", quizQuestions: [{ prompt: "新题" }], scoringCriteria: [{ name: "正确" }] });
    expect(saved().quizQuestions).toEqual([{ id: expect.any(String), prompt: "新题" }]);
    expect(saved().scoringCriteria).toEqual([{ id: expect.any(String), name: "正确" }]);
  });

  it("主观题：改题面，附件类型和评分标准照旧", async () => {
    publish("subjective", { subjectiveConfig: { prompt: "旧题面", allowedAttachmentTypes: ["pdf"] }, scoringCriteria: [{ id: "r1", name: "完整" }] });
    await save({ taskType: "subjective", subjectiveConfig: { prompt: "新题面" } });
    expect(saved()).toMatchObject({ subjectiveConfig: { prompt: "新题面", allowedAttachmentTypes: ["pdf"] }, scoringCriteria: [{ id: "r1", name: "完整" }] });

    vi.mocked(prisma.taskInstance.update).mockClear();
    await save({ taskType: "subjective", scoringCriteria: [{ name: "深度" }] });
    expect(saved()).toMatchObject({ subjectiveConfig: { prompt: "旧题面" }, scoringCriteria: [{ id: expect.any(String), name: "深度" }] });
  });

  it("老班级没存过自己那一份：以建任务时的那份为底存下来，没改的都在", async () => {
    vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({
      id: "i1", createdBy: "teacher", courseId: "c1", taskType: "quiz", status: "published", taskSnapshot: null,
      task: { id: "t1", taskType: "quiz", taskName: "原名", quizConfig: { mode: "fixed", timeLimitMinutes: 45 }, quizQuestions: [{ id: "q1", prompt: "旧题" }] },
    } as never);
    await save({ taskType: "quiz", quizConfig: { maxQuestions: 5 } });
    expect(saved()).toMatchObject({ id: "t1", taskName: "原名", quizConfig: { mode: "fixed", timeLimitMinutes: 45, maxQuestions: 5 }, quizQuestions: [{ id: "q1", prompt: "旧题" }] });
  });

  it("拿别的类型的设置来改：不收，也不写库", async () => {
    publish("quiz", {});
    await expect(save({ taskType: "simulation", simulationConfig: { scenario: "s" } })).rejects.toThrow("TASK_TYPE_MISMATCH");
    vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue(null);
    await expect(save({ taskType: "quiz" })).rejects.toThrow("INSTANCE_NOT_FOUND");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("已经发布的，不能改成学生没法做的样子", async () => {
    publish("quiz", { quizConfig: { mode: "fixed" }, quizQuestions: [] }, "published");
    await expect(save({ taskType: "quiz", quizConfig: { timeLimitMinutes: 20 } })).rejects.toThrow("TASK_CONFIG_INCOMPLETE");
    publish("subjective", { subjectiveConfig: { prompt: "题面", allowTextAnswer: true, allowedAttachmentTypes: [] }, scoringCriteria: [{ id: "r1", name: "完整", maxPoints: 10 }] }, "published");
    await expect(save({ taskType: "subjective", subjectiveConfig: { allowTextAnswer: false } })).rejects.toThrow("TASK_CONFIG_INCOMPLETE");
    await expect(save({ taskType: "subjective", scoringCriteria: [] })).rejects.toThrow("TASK_RUBRIC_REQUIRED");
    // 选择题没有选项或没有正确答案就没法做、没法判；原来就缺答案的旧题没动过，不拦着改别的
    const options = [{ id: "A", text: "对" }, { id: "B", text: "错" }];
    const old = { id: "q1", type: "single_choice", prompt: "旧题", options, correctOptionIds: [], points: 1 };
    publish("quiz", { quizConfig: { mode: "fixed" }, quizQuestions: [old] }, "published");
    for (const bad of [{ options: [] }, { correctOptionIds: ["C"] }]) {
      await expect(save({ taskType: "quiz", quizQuestions: [old, { ...old, id: undefined, correctOptionIds: ["A"], ...bad }] })).rejects.toThrow("QUIZ_QUESTION_INCOMPLETE");
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
    await save({ taskType: "quiz", quizQuestions: [{ ...old, points: 2 }] });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });

  it("告诉老师有几份已经批过，并在操作记录里标成「有人批过还改了」", async () => {
    publish("quiz", { quizConfig: { mode: "fixed" } });
    vi.mocked(prisma.$transaction).mockResolvedValue([{ id: "i1" }, 3] as never);
    expect(await save({ taskType: "quiz", quizConfig: { timeLimitMinutes: 5 } })).toMatchObject({ gradedCount: 3 });
    expect(prisma.submission.count).toHaveBeenCalledWith({ where: { taskInstanceId: "i1", status: "graded" } });
    expect(logAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ metadata: { taskType: "quiz", gradedCount: 3, force: true } }));
  });

  it("以前交的、没有自己那一份的：改之前先给它们存下来；任务本身后来又改过题的不动", async () => {
    const quizQuestions = [{ id: "q1", prompt: "旧题" }];
    const instance = (task: Record<string, unknown>) => vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({
      id: "i1", createdBy: "teacher", courseId: "c1", taskType: "quiz", status: "draft", taskSnapshot: { id: "t1", taskType: "quiz", taskName: "原名", quizQuestions }, task,
    } as never);
    instance({ quizQuestions, scoringCriteria: [] });
    await save({ taskType: "quiz", quizQuestions: [{ id: "q1", prompt: "新题" }] });
    expect(prisma.submission.updateMany).toHaveBeenCalledWith({
      where: { taskInstanceId: "i1", taskSnapshot: { equals: Prisma.DbNull } }, data: { taskSnapshot: expect.objectContaining({ quizQuestions }) },
    });
    vi.mocked(prisma.submission.updateMany).mockClear();
    instance({ quizQuestions: [{ id: "后来换过的编号" }], scoringCriteria: [] });
    await save({ taskType: "quiz", quizQuestions: [{ id: "q1", prompt: "新题" }] });
    expect(prisma.submission.updateMany).not.toHaveBeenCalled();
  });

  it("打开页面以后别人先存过的，不盖掉；测验的模式发布以后不收", async () => {
    publish("quiz", { quizConfig: { mode: "fixed" } });
    await save({ taskType: "quiz", contentVersion: 4, quizConfig: { timeLimitMinutes: 5 } });
    expect(vi.mocked(prisma.taskInstance.update).mock.calls[0][0].where).toEqual({ id: "i1", status: "draft", contentVersion: 4 });
    expect(updateTaskInstanceSnapshotSchema.parse({ taskType: "quiz", quizConfig: { mode: "adaptive", timeLimitMinutes: 5 } })).toEqual({ taskType: "quiz", quizConfig: { timeLimitMinutes: 5 } });
  });

  it("保存的一刻任务状态变了：提示已变化，不当成功", async () => {
    publish("quiz", { quizConfig: { mode: "fixed" } });
    vi.mocked(prisma.$transaction).mockRejectedValue(Object.assign(new Error("gone"), { code: "P2025" }));
    await expect(save({ taskType: "quiz", quizConfig: { timeLimitMinutes: 5 } })).rejects.toThrow("TASK_INSTANCE_CHANGED");
  });
});

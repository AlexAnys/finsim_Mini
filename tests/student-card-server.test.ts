/**
 * 学生作答卡（消费优化卡）的服务端行为：
 * - 交作业时按任务快照里的卡片设置重算核对结果，不信前端；任务没卡片就不存。
 * - 公布前学生拿到的提交里，核对结果被剥掉。
 * - 出题时只有开关对这位老师打开才接受卡片设置。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    $queryRaw: vi.fn(), $transaction: vi.fn(), taskInstance: { findUnique: vi.fn() }, user: { findUnique: vi.fn() },
    submission: { findUnique: vi.fn(), create: vi.fn(), count: vi.fn() },
    simulationSubmission: { create: vi.fn() }, asyncJob: { create: vi.fn(), findFirst: vi.fn() },
    task: { create: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    simulationConfig: { create: vi.fn(), upsert: vi.fn() },
    scoringCriterion: { count: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn() },
    quizQuestion: { count: vi.fn() },
  },
}));
vi.mock("@/lib/services/async-job.service", () => ({ scheduleAsyncJob: vi.fn() }));
vi.mock("@/lib/services/insight-invalidation", () => ({ invalidateSubmissionInsights: vi.fn(async () => {}) }));
vi.mock("@/lib/auth/resource-access", () => ({ assertSubmissionReadable: vi.fn(async () => {}) }));
vi.mock("@/lib/services/usage.service", () => ({ recordUsage: vi.fn(async () => true) }));
vi.mock("@/lib/services/feature-flag.service", () => ({ isFeatureEnabled: vi.fn(), isFeaturePaused: vi.fn(async () => false) }));
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn() }));

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { createSubmission, stripSubmissionForStudent } from "@/lib/services/submission.service";
import { createTaskInTransaction } from "@/lib/services/task.service";
import { recordUsage } from "@/lib/services/usage.service";
import { isFeatureEnabled, isFeaturePaused } from "@/lib/services/feature-flag.service";
import { emptySpendingAnswer, type SpendingCardConfig } from "@/lib/student-card/spending";
import { signReply, type ReceiptTurn } from "@/lib/simulation/transcript-receipt";

const fn = (value: unknown) => value as ReturnType<typeof vi.fn>;

const cardConfig: SpendingCardConfig = {
  template: "spending_optimization", version: 1, clientName: "小林",
  monthlyIncome: 9000, monthlyExpense: 7400, targetSurplus: 2500,
  items: [{ category: "服饰鞋包", original: 1100 }, { category: "饮品与非必要夜宵", original: 600 }],
};

function instanceWith(studentCard: unknown) {
  return {
    id: "instance", taskId: "task", taskType: "simulation", status: "published", classId: "class", contentVersion: 1,
    attemptsAllowed: null, course: null, taskSnapshot: null,
    task: { id: "task", taskName: "小林的购车目标", taskType: "simulation", simulationConfig: { scenario: "s", openingLine: "o", studentCard }, scoringCriteria: [], quizQuestions: [], allocationSections: [] },
  };
}

const transcript = [
  { id: "m1", role: "ai" as const, text: "奶茶夜宵每周留两次就好，全戒掉我做不到。", timestamp: "t" },
  { id: "m2", role: "student" as const, text: "好的", timestamp: "t" },
];

function filledAnswer() {
  const a = emptySpendingAnswer(cardConfig);
  a.items[0] = { ...a.items[0], adjusted: "500", saved: "600", quote: "编的一句话" };
  a.items[1] = { ...a.items[1], adjusted: "300", saved: "300", quote: "奶茶夜宵每周留两次就好", quoteMessageId: "m1" };
  a.summary = { saved: "900", surplus: "2400", rate: "27.78", gap: "0" };
  return a;
}

const input = (studentCard?: unknown) => ({
  requestId: "11111111-1111-4111-8111-111111111111", taskId: "task", taskInstanceId: "instance", taskType: "simulation" as const,
  transcript, taskVersion: 1, ...(studentCard ? { studentCard } : {}),
}) as Parameters<typeof createSubmission>[1];

beforeEach(() => {
  vi.resetAllMocks();
  fn(prisma.$transaction).mockImplementation(async (callback: (tx: unknown) => unknown) => callback(prisma));
  fn(prisma.$queryRaw).mockResolvedValue([]);
  fn(prisma.user.findUnique).mockResolvedValue({ role: "student", classId: "class" });
  fn(prisma.submission.count).mockResolvedValue(0);
  fn(prisma.submission.create).mockResolvedValue({ id: "sub", status: "submitted" });
  fn(prisma.asyncJob.create).mockResolvedValue({ id: "job", status: "queued" });
});

describe("老师中途改了开场白", () => {
  it("改之前就开始的对话照常交上，不转老师复核；没用过的开场白仍转", async () => {
    vi.stubEnv("AUTH_SECRET", "test-secret-for-opening-line-0123456789");
    const instance = instanceWith(null);
    Object.assign(instance.task.simulationConfig, { openingLine: "新开场白", previousOpeningLines: ["旧开场白"] });
    fn(prisma.taskInstance.findUnique).mockResolvedValue({ ...instance, taskSnapshot: instance.task });
    const handIn = async (opening: string) => {
      const said = [{ id: "m0", role: "ai" as const, text: opening, timestamp: "t" }, { id: "m1", role: "student" as const, text: "您好", timestamp: "t" }];
      await createSubmission("student", { ...input(), transcript: said } as Parameters<typeof createSubmission>[1]);
      return fn(prisma.submission.create).mock.lastCall?.[0].data.reviewReason;
    };
    expect([await handIn("旧开场白"), await handIn("新开场白")]).toEqual([null, null]);
    expect(await handIn("从没用过的话")).toContain("没有系统记录");
    vi.unstubAllEnvs();
  });
});

describe("交作业时的作答卡", () => {
  it("卡片暂停使用时，设了最少项数也能交对话，并保存未写完的卡片", async () => {
    const limits = { ...cardConfig, minItems: 2 };
    fn(prisma.taskInstance.findUnique).mockResolvedValue(instanceWith(limits));
    fn(isFeaturePaused).mockResolvedValueOnce(true);
    const draft = emptySpendingAnswer(limits);
    await createSubmission("student", input(draft));
    expect(prisma.simulationSubmission.create).toHaveBeenCalledTimes(1);
    expect(fn(prisma.simulationSubmission.create).mock.calls[0][0].data.studentCard.answer).toEqual(draft);
  });

  it("老师规定了项数：漏交、类别重复、没调整的行、超出上限都交不了", async () => {
    fn(prisma.taskInstance.findUnique).mockResolvedValue(instanceWith({ ...cardConfig, minItems: 2, maxItems: 2 }));
    const a = filledAnswer();
    const items = a.items;
    for (const bad of [undefined, [], items.slice(0, 1), [items[0], { ...items[0], category: "服饰 鞋包" }],
      [items[0], { ...items[1], adjusted: items[1].original }], [...items, items[0]]]) {
      await expect(createSubmission("student", input(bad && { ...a, items: bad }))).rejects.toThrow("CARD_ITEMS_INVALID");
    }
    expect(prisma.submission.create).not.toHaveBeenCalled();
    await createSubmission("student", input(a));
    expect(prisma.simulationSubmission.create).toHaveBeenCalledTimes(1);
  });

  it("任务有卡片：存设置、填写内容和服务端重算的核对结果，并记一次使用", async () => {
    fn(prisma.taskInstance.findUnique).mockResolvedValue(instanceWith(cardConfig));
    await createSubmission("student", input(filledAnswer()));
    const data = fn(prisma.simulationSubmission.create).mock.calls[0][0].data;
    expect(data.studentCard.config).toEqual(cardConfig);
    expect(data.studentCard.check.summary.surplus).toEqual({ status: "wrong", expected: 2500 });
    expect(data.studentCard.check.items[0].quote.status).toBe("not_found");
    expect(data.studentCard.check.items[1].quote).toEqual({ status: "linked", messageIndex: 1 });
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ feature: "student_card", action: "submit", userId: "student" }));
  });

  it("学生交卷时删掉卡片的发送记录：服务器按凭证认出客户对卡片的回应，照样不算原话证据", async () => {
    const before = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = "test-secret-for-card-replies-0123456789";
    try {
      fn(prisma.taskInstance.findUnique).mockResolvedValue(instanceWith(cardConfig));
      const binding = { taskInstanceId: "instance", studentId: "student" };
      const turns: Array<ReceiptTurn & { id: string; timestamp: string }> = [{ id: "m0", role: "ai", text: "o", timestamp: "t" }];
      const add = (id: string, role: string, text: string, kind?: "reply" | "card") =>
        turns.push({ id, role, text, timestamp: "t", ...(kind && { receipt: signReply(binding, turns, text, undefined, kind) }) });
      add("m1", "student", "你每月奶茶花多少？");
      add("m2", "ai", "奶茶每月六百左右。", "reply");
      add("m3", "ai", "奶茶夜宵每周留两次就好，全戒掉我做不到。", "card");
      const a = filledAnswer();
      a.items[0] = { ...a.items[0], quote: "奶茶每月六百左右", quoteMessageId: "m2" };
      a.items[1] = { ...a.items[1], quote: "奶茶夜宵每周留两次就好", quoteMessageId: "m3" };
      a.sends = [];
      await createSubmission("student", { ...input(a), transcript: turns } as Parameters<typeof createSubmission>[1]);
      expect(fn(prisma.submission.create).mock.calls[0][0].data.reviewReason).toBeNull();
      const check = fn(prisma.simulationSubmission.create).mock.calls[0][0].data.studentCard.check;
      expect(check.items[0].quote).toEqual({ status: "linked", messageIndex: 3 });
      expect(check.items[1].quote.status).toBe("not_found");
    } finally {
      if (before === undefined) delete process.env.AUTH_SECRET;
      else process.env.AUTH_SECRET = before;
    }
  });

  it("任务没卡片：前端传了也不存，不记使用", async () => {
    fn(prisma.taskInstance.findUnique).mockResolvedValue(instanceWith(null));
    await createSubmission("student", input(filledAnswer()));
    expect(fn(prisma.simulationSubmission.create).mock.calls[0][0].data.studentCard).toBeUndefined();
    // 作答卡不记使用；功能目录照常记一次模拟对话交卷
    expect(recordUsage).not.toHaveBeenCalledWith(expect.objectContaining({ feature: "student_card" }));
    expect(recordUsage).toHaveBeenCalledWith({ feature: "simulation", action: "submit", userId: "student", role: "student" });
  });

  it("没交卡片的老任务：写库内容和以前一样", async () => {
    fn(prisma.taskInstance.findUnique).mockResolvedValue(instanceWith(undefined));
    await createSubmission("student", input());
    expect(fn(prisma.simulationSubmission.create).mock.calls[0][0].data).toEqual({ submissionId: "sub", transcript, assets: undefined, studentCard: undefined });
  });

  it("新教学模式「AI 访谈学生」：看不到的资产配置不存（紧急停用时界面恢复配置，照常存）", async () => {
    const assets = { sections: [{ label: "配置", items: [{ label: "股票", value: 0 }] }], snapshots: [] };
    const interviewerInstance = () => {
      const inst = instanceWith(undefined);
      return { ...inst, task: { ...inst.task, simulationConfig: { ...inst.task.simulationConfig, teachingPlan: { mode: "practice", role: "interviewer", privateFacts: "", ledger: [] } } } };
    };
    fn(prisma.taskInstance.findUnique).mockResolvedValue(interviewerInstance());
    await createSubmission("student", { ...input(), assets } as Parameters<typeof createSubmission>[1]);
    expect(fn(prisma.simulationSubmission.create).mock.calls[0][0].data.assets).toBeUndefined();
    fn(isFeaturePaused).mockImplementation(async (key: string) => key === "teaching_mode");
    fn(prisma.taskInstance.findUnique).mockResolvedValue(interviewerInstance());
    await createSubmission("student", { ...input(), assets, requestId: "22222222-2222-4222-8222-222222222222" } as Parameters<typeof createSubmission>[1]);
    expect(fn(prisma.simulationSubmission.create).mock.calls[1][0].data.assets).toEqual(assets);
  });

  it("重复提交（同一 requestId）返回旧提交，不重复记使用", async () => {
    fn(prisma.taskInstance.findUnique).mockResolvedValue(instanceWith(cardConfig));
    fn(prisma.submission.findUnique).mockResolvedValue({ id: "old", taskInstanceId: "instance", deletedAt: null });
    await createSubmission("student", input(filledAnswer()));
    expect(prisma.simulationSubmission.create).not.toHaveBeenCalled();
    expect(recordUsage).not.toHaveBeenCalled();
  });
});

describe("公布前学生看到的提交", () => {
  it("作答卡的核对结果被剥掉，填写内容保留", () => {
    const out = stripSubmissionForStudent({
      status: "graded", releasedAt: null, score: 80,
      simulationSubmission: { transcript, evaluation: { totalScore: 80 }, conceptTags: [], studentCard: { config: cardConfig, answer: filledAnswer(), check: { wrongCount: 1 } } },
    });
    const card = (out.simulationSubmission as { studentCard: { check: unknown; answer: unknown } }).studentCard;
    expect(card.check).toBeNull();
    expect(card.answer).toEqual(filledAnswer());
  });

  it("没有作答卡的提交不多出 studentCard 字段", () => {
    const out = stripSubmissionForStudent({ status: "graded", releasedAt: null, simulationSubmission: { transcript, evaluation: null, conceptTags: [] } });
    expect(out.simulationSubmission).not.toHaveProperty("studentCard");
  });
});

describe("公布后学生看到的提交", () => {
  it("保留成绩、作答和卡片配置，核对结果始终只给老师看", () => {
    const card = { config: cardConfig, answer: filledAnswer(), check: { wrongCount: 1 }, checkedAt: "2026-12-28" };
    const row = {
      status: "graded", releasedAt: new Date(), score: 80, maxScore: 100,
      simulationSubmission: { transcript, evaluation: { totalScore: 80 }, studentCard: card },
    };
    const view = stripSubmissionForStudent(row);
    expect(view.analysisStatus).toBe("released");
    expect(view.score).toBe(80);
    expect(view.simulationSubmission.studentCard).toEqual({ ...card, check: null });
    expect(row.simulationSubmission.studentCard.check).toEqual({ wrongCount: 1 });
  });

  it("没有作答卡时不增加字段", () => {
    const row = { status: "graded", releasedAt: new Date(), simulationSubmission: { transcript } };
    expect(stripSubmissionForStudent(row).simulationSubmission).not.toHaveProperty("studentCard");
  });
});

describe("出题时的作答卡开关", () => {
  const taskInput = (studentCard: unknown) => ({
    taskType: "simulation" as const, taskName: "小林", practiceEnabled: false,
    simulationConfig: { scenario: "s", openingLine: "o", strictnessLevel: "MODERATE" as const, studentCard },
  }) as Parameters<typeof createTaskInTransaction>[2];

  beforeEach(() => {
    fn(prisma.task.create).mockResolvedValue({ id: "task-1" });
  });

  it("开关对这位老师打开：保存卡片设置并记「出题时选用」", async () => {
    fn(isFeatureEnabled).mockResolvedValue(true);
    await createTaskInTransaction(prisma as never, "teacher-1", taskInput(cardConfig));
    expect(fn(prisma.simulationConfig.create).mock.calls[0][0].data.studentCard).toEqual(cardConfig);
    expect(isFeatureEnabled).toHaveBeenCalledWith("student_card", "teacher-1");
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ action: "task_enabled", targetId: "task-1" }));
  });

  it("开关没打开：丢掉卡片设置，其余照常保存", async () => {
    fn(isFeatureEnabled).mockResolvedValue(false);
    await createTaskInTransaction(prisma as never, "teacher-2", taskInput(cardConfig));
    const data = fn(prisma.simulationConfig.create).mock.calls[0][0].data;
    expect(data).not.toHaveProperty("studentCard");
    expect(data.scenario).toBe("s");
    expect(recordUsage).not.toHaveBeenCalled();
  });

  it("没传卡片：不查开关，和以前完全一样", async () => {
    await createTaskInTransaction(prisma as never, "teacher-1", taskInput(undefined));
    expect(isFeatureEnabled).not.toHaveBeenCalled();
    expect(fn(prisma.simulationConfig.create).mock.calls[0][0].data).toEqual({ taskId: "task-1", scenario: "s", openingLine: "o", strictnessLevel: "MODERATE" });
  });

  it("传 null（去掉卡片）：转成数据库空值", async () => {
    fn(isFeatureEnabled).mockResolvedValue(true);
    await createTaskInTransaction(prisma as never, "teacher-1", taskInput(null));
    expect(fn(prisma.simulationConfig.create).mock.calls[0][0].data.studentCard).toBe(Prisma.DbNull);
  });
});

describe("出题时的新教学模式开关", () => {
  const plan = { mode: "practice", role: "customer", privateFacts: "问到才说", ledger: [] };
  const taskInput = (teachingPlan: unknown) => ({
    taskType: "simulation" as const, taskName: "小林", practiceEnabled: false,
    simulationConfig: { scenario: "s", openingLine: "o", strictnessLevel: "MODERATE" as const, teachingPlan },
  }) as Parameters<typeof createTaskInTransaction>[2];

  beforeEach(() => {
    fn(prisma.task.create).mockResolvedValue({ id: "task-1" });
  });

  it("开关对这位老师打开：保存设置并记「出题时打开」", async () => {
    fn(isFeatureEnabled).mockImplementation(async (key: string) => key === "teaching_mode");
    await createTaskInTransaction(prisma as never, "teacher-1", taskInput(plan));
    expect(fn(prisma.simulationConfig.create).mock.calls[0][0].data.teachingPlan).toEqual(plan);
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ feature: "teaching_mode", action: "task_enabled", targetId: "task-1" }));
  });

  it("开关没打开：丢掉设置，其余照常保存", async () => {
    fn(isFeatureEnabled).mockResolvedValue(false);
    await createTaskInTransaction(prisma as never, "teacher-2", taskInput(plan));
    const data = fn(prisma.simulationConfig.create).mock.calls[0][0].data;
    expect(data).not.toHaveProperty("teachingPlan");
    expect(data.scenario).toBe("s");
    expect(recordUsage).not.toHaveBeenCalled();
  });

  it("传 null（关掉）：转成数据库空值", async () => {
    fn(isFeatureEnabled).mockResolvedValue(true);
    await createTaskInTransaction(prisma as never, "teacher-1", taskInput(null));
    expect(fn(prisma.simulationConfig.create).mock.calls[0][0].data.teachingPlan).toBe(Prisma.DbNull);
  });
});

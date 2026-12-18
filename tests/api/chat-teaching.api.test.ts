/**
 * POST /api/ai/chat · 新教学模式（试做功能 teaching_mode）
 * 只看发布快照里这个任务有没有打开；紧急停用时回到原来的对话。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureUsers, mockAuthResult } from "../_fixtures/users";
import { buildJsonRequest } from "../_fixtures/requests";
import { emptySpendingAnswer, type SpendingCardConfig } from "@/lib/student-card/spending";

vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/auth/resource-access", () => ({ assertTaskInstanceReadable: vi.fn(), assertTaskReadable: vi.fn() }));
vi.mock("@/lib/services/ai.service", () => ({ chatReply: vi.fn(), chatReplyStream: vi.fn() }));
vi.mock("@/lib/services/task-version", () => ({ loadInstanceGradingTask: vi.fn() }));
vi.mock("@/lib/services/feature-flag.service", () => ({ isFeaturePaused: vi.fn() }));
vi.mock("@/lib/services/usage.service", () => ({ recordUsage: vi.fn(async () => true) }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { taskInstance: { findUnique: vi.fn() }, simulationConfig: { findUnique: vi.fn() }, task: { findUnique: vi.fn() } } }));

const { requireAuth } = await import("@/lib/auth/guards");
const access = await import("@/lib/auth/resource-access");
const ai = await import("@/lib/services/ai.service");
const version = await import("@/lib/services/task-version");
const flags = await import("@/lib/services/feature-flag.service");
const usage = await import("@/lib/services/usage.service");
const { prisma } = await import("@/lib/db/prisma");
const { POST } = await import("@/app/api/ai/chat/route");

const INSTANCE = "22222222-2222-4222-8222-222222222222";
const TASK = "33333333-3333-4333-8333-333333333333";
const cardConfig: SpendingCardConfig = {
  template: "spending_optimization", version: 1, clientName: "小林",
  monthlyIncome: 9000, monthlyExpense: 7400, targetSurplus: 2500, items: [{ category: "服饰鞋包", original: 1100 }, {}],
};
const card = emptySpendingAnswer(cardConfig);
const body = (over: Record<string, unknown> = {}) => ({
  taskId: TASK, taskInstanceId: INSTANCE, scenario: "s",
  transcript: [{ role: "ai", text: "你好" }, { role: "student", text: "你好小林" }],
  messageType: "card_submission", card, ...over,
});
const frozen = (studentCard: unknown, teachingPlan?: unknown) => ({
  taskName: "小林的预算", requirements: "问清预算",
  simulationConfig: { scenario: "冻结场景", openingLine: "o", systemPrompt: null, studentCard, teachingPlan },
  scoringCriteria: [{ name: "沟通", description: "问清动机" }],
});
const reply = { reply: "我看了卡片，可以。", mood: { score: 0.2, key: "RELAXED", label: "放松" }, studentPerf: 0.8, deviatedDimensions: [], hintTriggered: false, cardVerdict: "confirmed" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireAuth).mockResolvedValue(mockAuthResult(fixtureUsers.studentA1) as never);
  vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({ taskId: TASK, createdBy: "teacher", task: { simulationConfig: { systemPrompt: null } } } as never);
  vi.mocked(access.assertTaskInstanceReadable).mockResolvedValue(undefined as never);
  vi.mocked(version.loadInstanceGradingTask).mockResolvedValue(frozen(cardConfig) as never);
  vi.mocked(flags.isFeaturePaused).mockResolvedValue(false);
  vi.mocked(ai.chatReply).mockResolvedValue(reply as never);
});

const ask = { messageType: "user_message", card: undefined, transcript: [{ role: "ai", text: "你好" }, { role: "student", text: "请问你每月奶茶花多少？" }] };
const plan = { mode: "assessment", role: "customer", privateFacts: "问到才说有重复订阅", ledger: [{ category: "奶茶", original: 600, minimum: 200 }] };
const input = () => vi.mocked(ai.chatReply).mock.calls[0][1] as { teaching?: { plan: unknown; requirements?: string; cardFacts?: string; descriptions: string[] } };

describe("POST /api/ai/chat · 新教学模式", () => {
  it("任务没打开：不带教学上下文，和原来一样", async () => {
    vi.mocked(version.loadInstanceGradingTask).mockResolvedValue(frozen(null) as never);
    expect((await POST(buildJsonRequest("/api/ai/chat", "POST", body(ask)))).status).toBe(200);
    expect(input().teaching).toBeUndefined();
    expect(usage.recordUsage).not.toHaveBeenCalled();
  });

  it("任务打开了：按发布快照带上设置、要求、维度说明和卡片原账，学生第一轮记一次使用", async () => {
    vi.mocked(version.loadInstanceGradingTask).mockResolvedValue(frozen(cardConfig, plan) as never);
    expect((await POST(buildJsonRequest("/api/ai/chat", "POST", body(ask)))).status).toBe(200);
    expect(input().teaching).toMatchObject({ plan: { mode: "assessment", privateFacts: "问到才说有重复订阅" }, descriptions: ["问清动机"] });
    expect(input().teaching?.requirements).toContain("月均账本（元） · 奶茶 600 元");
    expect(input().teaching?.cardFacts).toContain("月收入9000");
    expect(usage.recordUsage).toHaveBeenCalledWith(expect.objectContaining({ feature: "teaching_mode", action: "chat", targetId: INSTANCE }));
  });

  it("学生不能自己带教学设置：只认快照", async () => {
    vi.mocked(version.loadInstanceGradingTask).mockResolvedValue(frozen(null) as never);
    await POST(buildJsonRequest("/api/ai/chat", "POST", body({ ...ask, teaching: { plan } })));
    expect(input().teaching).toBeUndefined();
  });

  it("紧急停用：回到原来的对话", async () => {
    vi.mocked(version.loadInstanceGradingTask).mockResolvedValue(frozen(null, plan) as never);
    vi.mocked(flags.isFeaturePaused).mockImplementation(async (key: string) => key === "teaching_mode");
    await POST(buildJsonRequest("/api/ai/chat", "POST", body(ask)));
    expect(input().teaching).toBeUndefined();
  });

  it("学生必须带发布编号：只带任务编号或都不带会绕开考核关提示，直接拒绝", async () => {
    vi.mocked(version.loadInstanceGradingTask).mockResolvedValue(frozen(null, plan) as never);
    for (const over of [{ taskInstanceId: undefined }, { taskId: undefined, taskInstanceId: undefined }]) {
      const res = await POST(buildJsonRequest("/api/ai/chat", "POST", body({ ...ask, ...over })));
      expect(res.status).toBe(403);
    }
    expect(ai.chatReply).not.toHaveBeenCalled();
  });

  it("老师只带任务编号预览时照常对话", async () => {
    vi.mocked(requireAuth).mockResolvedValue(mockAuthResult(fixtureUsers.teacher1) as never);
    vi.mocked(prisma.simulationConfig.findUnique).mockResolvedValue({ systemPrompt: null } as never);
    vi.mocked(prisma.task.findUnique).mockResolvedValue({ creatorId: "teacher" } as never);
    const res = await POST(buildJsonRequest("/api/ai/chat", "POST", body({ ...ask, taskInstanceId: undefined })));
    expect(res.status).toBe(200);
    expect(input().teaching).toBeUndefined();
  });
});

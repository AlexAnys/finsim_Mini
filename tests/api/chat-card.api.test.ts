/**
 * POST /api/ai/chat · 学生作答卡发给客户确认（messageType=card_submission）
 * 200 / 401 / 403，加上卡片特有的 400：没带卡片、任务没卡片、功能被紧急停用。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureUsers, mockAuthError, mockAuthResult } from "../_fixtures/users";
import { buildJsonRequest } from "../_fixtures/requests";
import { defaultPlan } from "@/lib/learning/plan";
import { emptySpendingAnswer, type SpendingCardConfig } from "@/lib/student-card/spending";

vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/auth/resource-access", () => ({ assertTaskInstanceReadable: vi.fn(), assertTaskReadable: vi.fn() }));
vi.mock("@/lib/services/ai.service", () => ({ chatReply: vi.fn(), chatReplyStream: vi.fn() }));
vi.mock("@/lib/services/task-version", () => ({ loadInstanceGradingTask: vi.fn() }));
vi.mock("@/lib/services/feature-flag.service", () => ({ isFeaturePaused: vi.fn() }));
vi.mock("@/lib/services/usage.service", () => ({ recordUsage: vi.fn(async () => true) }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { taskInstance: { findUnique: vi.fn() }, simulationConfig: { findUnique: vi.fn() } } }));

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
const frozen = (studentCard: unknown) => ({
  simulationConfig: { scenario: "冻结场景", openingLine: "o", systemPrompt: null, studentCard },
  scoringCriteria: [{ name: "沟通" }],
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

describe("POST /api/ai/chat · card_submission", () => {
  it("401 未登录", async () => {
    vi.mocked(requireAuth).mockResolvedValue(mockAuthError(401, "UNAUTHORIZED", "未登录") as never);
    expect((await POST(buildJsonRequest("/api/ai/chat", "POST", body()))).status).toBe(401);
  });

  it("403 不是这个班的任务", async () => {
    vi.mocked(access.assertTaskInstanceReadable).mockRejectedValue(new Error("FORBIDDEN"));
    expect((await POST(buildJsonRequest("/api/ai/chat", "POST", body()))).status).toBe(403);
    expect(ai.chatReply).not.toHaveBeenCalled();
  });

  it("200 卡片按任务设置渲染给 AI 客户，返回客户表态，记一次「发给客户」", async () => {
    const res = await POST(buildJsonRequest("/api/ai/chat", "POST", body()));
    expect(res.status).toBe(200);
    expect((await res.json()).data.cardVerdict).toBe("confirmed");
    const input = vi.mocked(ai.chatReply).mock.calls[0][1] as unknown as Record<string, unknown>;
    expect(input.messageType).toBe("card_submission");
    expect(input.cardText).toContain("月收入 9,000 元");
    expect(input).not.toHaveProperty("card");
    expect(usage.recordUsage).toHaveBeenCalledWith(expect.objectContaining({ feature: "student_card", action: "send_to_client", role: "student", targetId: INSTANCE }));
  });

  it("400 使用冻结的项数限制，不能通过直接发送或空卡绕过", async () => {
    vi.mocked(version.loadInstanceGradingTask).mockResolvedValue(frozen({ ...cardConfig, items: [], maxItems: 1 }) as never);
    for (const items of [card.items, []]) {
      const res = await POST(buildJsonRequest("/api/ai/chat", "POST", body({ card: { ...card, items } })));
      expect(res.status).toBe(400);
    }
    expect(ai.chatReply).not.toHaveBeenCalled();
  });

  it("400 没带卡片", async () => {
    expect((await POST(buildJsonRequest("/api/ai/chat", "POST", body({ card: undefined })))).status).toBe(400);
    expect(ai.chatReply).not.toHaveBeenCalled();
  });

  it("400 任务没有作答卡（不能借卡片通道调 AI）", async () => {
    vi.mocked(version.loadInstanceGradingTask).mockResolvedValue(frozen(null) as never);
    const res = await POST(buildJsonRequest("/api/ai/chat", "POST", body()));
    expect(res.status).toBe(400);
    expect(ai.chatReply).not.toHaveBeenCalled();
    expect(usage.recordUsage).not.toHaveBeenCalled();
  });

  it("400 作答卡被紧急停用", async () => {
    vi.mocked(flags.isFeaturePaused).mockResolvedValue(true);
    expect((await POST(buildJsonRequest("/api/ai/chat", "POST", body()))).status).toBe(400);
    expect(ai.chatReply).not.toHaveBeenCalled();
  });

  it("普通发消息：不带 cardText，不记使用；客户知道卡片上写的收支、知道要等学生发卡片", async () => {
    const marked = [{ role: "ai", text: "你好" }, { role: "ai", text: "卡片可以，谢谢你", handIn: true, end: true }, { role: "student", text: "还有一点" }];
    vi.mocked(ai.chatReply).mockResolvedValue({ ...reply, end: true } as never);
    const res = await POST(buildJsonRequest("/api/ai/chat", "POST", body({ messageType: undefined, card: undefined, transcript: marked })));
    expect(res.status).toBe(200);
    expect((await res.json()).data.end).toBe(true);
    const input = vi.mocked(ai.chatReply).mock.calls[0][1] as unknown as Record<string, unknown>;
    expect(input.cardText).toBeUndefined();
    expect(usage.recordUsage).not.toHaveBeenCalled();
    expect(input.transcript).toEqual(marked); // 收没收尾、看没看过方案，要一路带给客户
    expect(input.brief).toMatchObject({ handIn: "消费优化卡", account: "每月收入 9000 元，支出 7400 元，想做到每月结余 2500 元；其中 服饰鞋包 1100 元。" });
  });

  it("老师预览遇到的客户和学生一样；新教学模式不取这份考点", async () => {
    const brief = async () => {
      await POST(buildJsonRequest("/api/ai/chat", "POST", body({ messageType: undefined, card: undefined })));
      return (vi.mocked(ai.chatReply).mock.lastCall![1] as { brief?: unknown }).brief;
    };
    const forStudent = await brief();
    expect(forStudent).toMatchObject({ criteria: [{ name: "沟通" }] });
    vi.mocked(requireAuth).mockResolvedValue(mockAuthResult(fixtureUsers.teacher1) as never);
    expect(await brief()).toEqual(forStudent);
    const task = frozen(cardConfig);
    vi.mocked(version.loadInstanceGradingTask).mockResolvedValue({ taskName: "t", ...task, simulationConfig: { ...task.simulationConfig, teachingPlan: defaultPlan() } } as never);
    expect(await brief()).toBeUndefined();
  });
});

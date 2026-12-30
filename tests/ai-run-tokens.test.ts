import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    aiRun: {
      create: vi.fn(),
      update: vi.fn(),
    },
    aiToolSetting: { findUnique: vi.fn() },
  },
}));

vi.mock("ai", () => ({
  generateText: vi.fn(),
  streamText: vi.fn(),
}));

// Mock provider creation to avoid env-dependent code paths
vi.mock("@ai-sdk/openai-compatible", () => ({
  createOpenAICompatible: vi.fn(() => ({
    chat: vi.fn(() => ({})),
  })),
}));

import { prisma } from "@/lib/db/prisma";
import { generateText } from "ai";

const mk = (fn: unknown) => fn as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.DEEPSEEK_API_KEY = "test-key";
});

describe("AiRun tokens + summary persistence (Unit 11)", () => {
  it("createAiRun 只记录提示词版本和输入总长度", async () => {
    mk(prisma.aiRun.create).mockResolvedValue({ id: "run-1" });
    mk(prisma.aiRun.update).mockResolvedValue({});
    mk(generateText).mockResolvedValue({
      text: "hello",
      usage: { inputTokens: 50, outputTokens: 12 },
    });

    const { aiGenerateText } = await import("@/lib/services/ai.service");
    const userPrompt = "请生成一份周课表 ".repeat(40); // > 200 chars
    await aiGenerateText("weeklyInsight", "u1", "sys", userPrompt);

    const createCall = mk(prisma.aiRun.create).mock.calls[0]?.[0];
    expect(createCall?.data?.summary).toBeDefined();
    expect(createCall.data.summary).toBe(`提示词 v1 · 输入 ${createCall.data.inputSize} 字`);
    expect(JSON.stringify(createCall.data)).not.toContain(userPrompt.slice(0, 200));
    expect(mk(prisma.aiRun.update).mock.calls[0][0].data).not.toHaveProperty("summary");
  });

  it("finishAiRun persists inputTokens + outputTokens + costEstUSD on success", async () => {
    mk(prisma.aiRun.create).mockResolvedValue({ id: "run-2" });
    mk(prisma.aiRun.update).mockResolvedValue({});
    mk(generateText).mockResolvedValue({
      text: "result",
      usage: { inputTokens: 1000, outputTokens: 500 },
    });

    const { aiGenerateText } = await import("@/lib/services/ai.service");
    await aiGenerateText("weeklyInsight", "u2", "sys", "short prompt");

    const updateCall = mk(prisma.aiRun.update).mock.calls[0]?.[0];
    expect(updateCall?.data?.status).toBe("succeeded");
    expect(updateCall?.data?.inputTokens).toBe(1000);
    expect(updateCall?.data?.outputTokens).toBe(500);
    // deepseek-flash → cost = (1000 * 0.0003 + 500 * 0.0012) / 1000 = 0.0009
    expect(updateCall?.data?.costEstUSD).toBeCloseTo(0.0009, 6);
  });

  it("finishAiRun persists inputTokens=null when SDK omits usage", async () => {
    mk(prisma.aiRun.create).mockResolvedValue({ id: "run-4" });
    mk(prisma.aiRun.update).mockResolvedValue({});
    mk(generateText).mockResolvedValue({ text: "x" });

    const { aiGenerateText } = await import("@/lib/services/ai.service");
    await aiGenerateText("weeklyInsight", "u4", "sys", "prompt");

    const updateCall = mk(prisma.aiRun.update).mock.calls[0]?.[0];
    expect(updateCall?.data?.inputTokens).toBeNull();
    expect(updateCall?.data?.outputTokens).toBeNull();
    expect(updateCall?.data?.costEstUSD).toBeNull();
  });
});

/** AI 服务报错时，AiRun 要留下真正的原因：自动开的问题单靠它说明是限流、欠费还是对方故障。 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ prisma: {
  aiToolSetting: { findUnique: vi.fn() },
  aiRun: { create: vi.fn(), update: vi.fn() },
} }));
vi.mock("ai", async (original) => ({ ...(await original<typeof import("ai")>()), generateText: vi.fn(), streamText: vi.fn() }));
vi.mock("@ai-sdk/openai", () => ({ createOpenAI: vi.fn(() => ({ chat: (model: string) => ({ model }) })) }));

import { generateText, streamText } from "ai";
import { prisma } from "@/lib/db/prisma";
import { aiGenerateText, chatReplyStream } from "@/lib/services/ai.service";

const original = { ...process.env };
const overloaded = () => Object.assign(new Error("Server Overloaded"), { name: "AI_APICallError", statusCode: 503 });
const savedError = () => vi.mocked(prisma.aiRun.update).mock.calls.at(-1)?.[0].data.error;

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const key of Object.keys(process.env)) if (/^(AI_|MIMO_|QWEN_|DEEPSEEK_|GEMINI_|OPENAI_)/.test(key)) delete process.env[key];
  Object.assign(process.env, { AI_PROVIDER: "qwen", QWEN_API_KEY: "local-fixture", QWEN_MODEL: "qwen-plus" });
  vi.mocked(prisma.aiToolSetting.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.aiRun.create).mockResolvedValue({ id: "run" } as never);
  vi.mocked(prisma.aiRun.update).mockResolvedValue({} as never);
});
afterEach(() => { process.env = { ...original }; });

const chat = async () => {
  const { replyStream, meta } = await chatReplyStream("student", { transcript: [{ role: "student", text: "你好" }], scenario: "x" });
  for await (const chunk of replyStream) void chunk;
  return meta();
};

it("流式对话：上游报错只通知 onError、内容提前结束，也要记下原来的错误和状态码；学生看到的不变", async () => {
  vi.mocked(streamText).mockImplementation(((args: { onError: (event: { error: unknown }) => void }) => {
    args.onError({ error: overloaded() });
    return { textStream: (async function* () {})(), get totalUsage() { return Promise.reject(new Error("no output")); } };
  }) as never);
  await expect(chat()).resolves.toMatchObject({ degraded: true, reply: "客户暂时没有回应，请稍后再试。" });
  expect(savedError()).toBe("Server Overloaded (HTTP 503)");
});

it("流式对话：到了时间上限被我们断流，SDK 不报错只剩半截内容，要记成超时", async () => {
  vi.mocked(streamText).mockImplementation(((args: { abortSignal: AbortSignal }) => ({
    textStream: (async function* () {
      yield '{"reply":"我想';
      await new Promise<void>((resolve) => args.abortSignal.addEventListener("abort", () => resolve()));
    })(),
    get totalUsage() { return Promise.reject(new Error("no output")); },
  })) as never);
  const { replyStream, meta } = await chatReplyStream("student", { transcript: [{ role: "student", text: "你好" }], scenario: "x" }, { timeoutMs: 30 });
  for await (const chunk of replyStream) void chunk;
  await expect(meta()).resolves.toMatchObject({ degraded: true });
  expect(savedError()).toBe("AI_TIMEOUT");
});

it("流式对话：上游没报错、只是内容不合格，照旧记格式错误", async () => {
  vi.mocked(streamText).mockReturnValue({ textStream: (async function* () { yield "不是 JSON"; })(), totalUsage: Promise.resolve({}) } as never);
  await expect(chat()).resolves.toMatchObject({ degraded: true });
  expect(savedError()).toMatch(/JSON/);
});

it("普通调用：同样带上状态码", async () => {
  vi.mocked(generateText).mockRejectedValue(overloaded());
  await expect(aiGenerateText("studyBuddyReply", "student", "s", "u")).rejects.toThrow("Server Overloaded");
  expect(savedError()).toBe("Server Overloaded (HTTP 503)");
});

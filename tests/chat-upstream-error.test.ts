/**
 * 模拟对话遇到 AI 服务报错。用真的 AI SDK，只在网络层放假的 AI 服务：
 * SDK 流式调用时不会把上游报错抛出来，只会让内容提前结束，用假 SDK 测不出这个问题。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ prisma: {
  aiToolSetting: { findUnique: vi.fn() },
  aiRun: { create: vi.fn(), update: vi.fn() },
} }));

import { prisma } from "@/lib/db/prisma";
import { z } from "zod";
import { aiGenerateJSON, chatReplyStream } from "@/lib/services/ai.service";

const FAKE_CUSTOMER_LINE = "客户暂时没有回应";
const original = { ...process.env };
type Script = (signal: AbortSignal | null | undefined) => Response | Promise<Response>;
let upstream: Record<string, Script>;
let called: string[];

const answer = (reply: string) => JSON.stringify({ reply, mood_score: 0.3, mood_label: "犹豫", student_perf: 0.8, deviated_dimensions: [] });
const fail = (status: number): Script => () => Response.json({ error: { message: "Server Overloaded", type: "server_error", code: "x" } }, { status });
const json = (content: string): Script => () => Response.json({
  id: "1", object: "chat.completion", created: 1, model: "m",
  choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
});
/** 流式返回；after：发完之后正常结束、AI 服务自己中断收尾、断线，还是一直挂着 */
const stream = (pieces: string[], after: "end" | "cut" | "break" | "hang" = "end", gapMs = 0): Script => (signal) => {
  const encoder = new TextEncoder();
  const line = (delta: object, finish: string | null = null) =>
    encoder.encode(`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  return new Response(new ReadableStream({
    async start(controller) {
      signal?.addEventListener("abort", () => { try { controller.error(signal.reason); } catch { /* 已经结束 */ } });
      for (const [i, content] of pieces.entries()) {
        if (gapMs && i) await new Promise((resolve) => setTimeout(resolve, gapMs));
        if (signal?.aborted) return;
        controller.enqueue(line({ content }));
      }
      if (after === "hang") return;
      if (after === "break") { await new Promise((resolve) => setTimeout(resolve, 5)); return controller.error(new TypeError("terminated")); }
      controller.enqueue(line({}, after === "cut" ? "insufficient_system_resource" : "stop"));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  }), { headers: { "Content-Type": "text/event-stream" } });
};
/** 接了请求却一直不回 */
const silent: Script = (signal) => new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason)));

const FLASH = "deepseek-flash";
const PRO = "deepseek-v4-pro";

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const key of Object.keys(process.env)) if (/^(AI_|MIMO_|QWEN_|DEEPSEEK_|GEMINI_|OPENAI_)/.test(key)) delete process.env[key];
  // 和正式服务器一致：主用和「备用」都配成 Flash
  Object.assign(process.env, { DEEPSEEK_API_KEY: "local-fixture", AI_SIMULATION_MODEL: FLASH, AI_SIMULATION_FALLBACK_PROVIDER: "deepseek", AI_SIMULATION_FALLBACK_MODEL: FLASH });
  vi.mocked(prisma.aiToolSetting.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.aiRun.create).mockImplementation((async ({ data }: { data: { model: string } }) => ({ id: data.model })) as never);
  vi.mocked(prisma.aiRun.update).mockResolvedValue({} as never);
  called = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const { model } = JSON.parse(String(init.body)) as { model: string };
    called.push(model);
    return (upstream[model] ?? fail(500))(init.signal);
  }));
});
afterEach(() => { process.env = { ...original }; vi.unstubAllGlobals(); });

/** 学生屏幕上先后出现的字，和最后存进对话记录的客户回复 */
async function talk(options: { timeoutMs?: number } = {}) {
  let shown = "";
  try {
    const { replyStream, meta } = await chatReplyStream("student", { transcript: [{ role: "student", text: "你好" }], scenario: "x" }, options);
    for await (const chunk of replyStream) shown += chunk;
    return { shown, saved: (await meta()).reply, failed: null };
  } catch (error) {
    return { shown, saved: null, failed: error as Error };
  }
}
const runs = () => vi.mocked(prisma.aiRun.update).mock.calls.map(([{ where, data }]) => [where.id, data.status, data.error ?? null]);

describe("模拟对话 · AI 服务报错", () => {
  it.each([429, 503])("主模型报 HTTP %i：换备用模型回答，学生看到的是真的客户回复", async (status) => {
    upstream = { [FLASH]: fail(status), [PRO]: json(answer("我想先了解风险。")) };
    expect(await talk()).toEqual({ shown: "我想先了解风险。", saved: "我想先了解风险。", failed: null });
    expect(called).toEqual([FLASH, PRO]);
    expect(runs()).toEqual([[FLASH, "failed", `Server Overloaded (HTTP ${status})`], [PRO, "succeeded", null]]);
  });

  it("服务器上主用和备用还写着停用的旧模型名：按新名请求，备用仍换成 Pro", async () => {
    Object.assign(process.env, { AI_SIMULATION_MODEL: "deepseek-v4-flash", AI_SIMULATION_FALLBACK_MODEL: "deepseek-v4-flash" });
    upstream = { [FLASH]: fail(503), [PRO]: json(answer("我想先了解风险。")) };
    expect(await talk()).toMatchObject({ saved: "我想先了解风险。", failed: null });
    expect(called).toEqual([FLASH, PRO]);
  });

  it("主备都报错：告诉学生重试，不把系统编的话当成客户说的存进对话", async () => {
    upstream = { [FLASH]: fail(503), [PRO]: fail(503) };
    const result = await talk();
    expect(result.failed?.message).toBe("Server Overloaded");
    expect(result).toMatchObject({ shown: "", saved: null });
    expect(JSON.stringify(result)).not.toContain(FAKE_CUSTOMER_LINE);
  });

  it("主模型接了请求一直不回：留出时间换备用模型", async () => {
    upstream = { [FLASH]: silent, [PRO]: json(answer("我想先了解风险。")) };
    expect(await talk({ timeoutMs: 1500 })).toMatchObject({ saved: "我想先了解风险。", failed: null });
    expect(runs()[0]).toEqual([FLASH, "failed", "AI_TIMEOUT"]);
  });

  it("AI 返回成功但什么都没说：同样换备用模型", async () => {
    upstream = { [FLASH]: stream([]), [PRO]: json(answer("我想先了解风险。")) };
    expect(await talk()).toMatchObject({ saved: "我想先了解风险。", failed: null });
    expect(runs()[0]).toEqual([FLASH, "failed", "AI_EMPTY_RESPONSE"]);
  });

  it.each([
    ["话里有引号和逗号", '{"reply":"他们说\\"稳健\\"，我不太懂。",', '他们说"稳健"，我不太懂。'],
    ["话里有换行", '{"reply":"第一点。\\n第二点。",', "第一点。\n第二点。"],
    ["刚说完就断", '{"reply":"我想先了解风险。"', "我想先了解风险。"],
    ["外面包了代码框", '```json\n{"reply":"我想先了解风险。",', "我想先了解风险。"],
  ])("说完整句后断线（%s）：存下来的就是学生看到的那句", async (_name, raw, said) => {
    upstream = { [FLASH]: stream([raw, ""], "break") };
    expect(await talk()).toEqual({ shown: said, saved: said, failed: null });
  });

  it("AI 服务自己中断、话说到一半就收尾：不把半句话存成客户的话", async () => {
    upstream = { [FLASH]: stream(['{"reply":"我想先'], "cut"), [PRO]: json(answer("另一个回答。")) };
    const result = await talk();
    expect(result.failed?.message).toBe("AI_INCOMPLETE_RESPONSE");
    expect(result.saved).toBeNull();
    expect(called).toEqual([FLASH]);
  });

  it.each(['{"reply":"","mood_score":0.3}', '{"mood_score":0.3}', "{", "[MOOD: HAPPY]"])("返回里没有客户的话（%s）：换备用模型，不把原始内容给学生看", async (raw) => {
    upstream = { [FLASH]: stream([raw]), [PRO]: json(answer("我想先了解风险。")) };
    expect(await talk()).toEqual({ shown: "我想先了解风险。", saved: "我想先了解风险。", failed: null });
    expect(runs()[0]).toEqual([FLASH, "failed", "AI_EMPTY_RESPONSE"]);
  });

  it("没按 JSON 回、直接说话：照旧当成客户的话", async () => {
    upstream = { [FLASH]: stream(["我想先了解风险。"]) };
    expect(await talk()).toMatchObject({ saved: "我想先了解风险。", failed: null });
  });

  it("换备用模型不多占学生的次数额度", async () => {
    Object.assign(process.env, { AI_RATE_LIMIT_ENABLED: "true", AI_RATE_LIMIT_MAX_PER_FEATURE: "1" });
    upstream = { [FLASH]: fail(503), [PRO]: json(answer("我想先了解风险。")) };
    expect(await talk()).toMatchObject({ saved: "我想先了解风险。", failed: null });
  });

  it("客户说到一半断线：不换模型接着说，也不把半句话存成客户的话", async () => {
    upstream = { [FLASH]: stream(['{"reply":"我想先', "了解"], "break"), [PRO]: json(answer("另一个回答。")) };
    const result = await talk();
    expect(result).toMatchObject({ shown: "我想先了解", saved: null });
    expect(result.failed).toBeTruthy();
    expect(called).toEqual([FLASH]);
  });

  it("只收到字段名就断线：客户还没开口，照样换备用模型", async () => {
    upstream = { [FLASH]: stream(['{"reply"'], "break"), [PRO]: json(answer("我想先了解风险。")) };
    expect(await talk()).toEqual({ shown: "我想先了解风险。", saved: "我想先了解风险。", failed: null });
  });

  it("客户的话已经说完、只差后面的心情分时断线：这句话照样算数", async () => {
    upstream = { [FLASH]: stream(['{"reply":"我想先了解风险。",', '"mood_score":0.3'], "break") };
    expect(await talk()).toEqual({ shown: "我想先了解风险。", saved: "我想先了解风险。", failed: null });
    expect(called).toEqual([FLASH]);
  });

  it("主模型说得慢但一直在说：不因为有了备用模型就提前掐断", async () => {
    // 第二段在 65% 的换人时间点之后、总时限之前才到
    upstream = { [FLASH]: stream(['{"reply":"我想先', '了解风险。","mood_score":0.3,"mood_label":"犹豫","student_perf":0.8}'], "end", 1150), [PRO]: json(answer("另一个回答。")) };
    expect(await talk({ timeoutMs: 1500 })).toMatchObject({ saved: "我想先了解风险。", failed: null });
    expect(called).toEqual([FLASH]);
  });

  it("说到一半卡住：到总时限算超时，让学生重试", async () => {
    upstream = { [FLASH]: stream(['{"reply":"我想先'], "hang"), [PRO]: json(answer("另一个回答。")) };
    const result = await talk({ timeoutMs: 200 });
    expect(result.failed?.message).toBe("AI_TIMEOUT");
    expect(result.saved).toBeNull();
  });

  it("调用方没读回复流、直接要结果：同一套处理，不会一直等", async () => {
    upstream = { [FLASH]: fail(503), [PRO]: json(answer("我想先了解风险。")) };
    const { meta } = await chatReplyStream("student", { transcript: [{ role: "student", text: "你好" }], scenario: "x" });
    expect(await meta()).toMatchObject({ reply: "我想先了解风险。", degraded: false });
  });
});

describe("备用模型的范围", () => {
  it("老师自己选了 Pro 做模拟对话：备用还是配置里的 Flash", async () => {
    vi.mocked(prisma.aiToolSetting.findUnique).mockResolvedValue({ provider: "deepseek", model: PRO } as never);
    upstream = { [PRO]: fail(503), [FLASH]: json(answer("我想先了解风险。")) };
    expect(await talk()).toMatchObject({ saved: "我想先了解风险。" });
    expect(called).toEqual([PRO, FLASH]);
  });

  it("批改不跟着变：换批改模型会影响给分，这里不动", async () => {
    Object.assign(process.env, { AI_QUIZ_GRADE_MODEL: FLASH, AI_QUIZ_GRADE_FALLBACK_MODEL: FLASH });
    upstream = { [FLASH]: fail(503), [PRO]: json('{"ok":true}') };
    await expect(aiGenerateJSON("quizGrade", "u", "s", "p", z.object({ ok: z.boolean() }))).rejects.toThrow();
    expect(called).toEqual([FLASH]);
  });
});

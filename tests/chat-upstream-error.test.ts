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
/** 按请求的先后顺序，AI 服务各怎么回；用完了一律报错 */
let upstream: Script[];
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

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  for (const key of Object.keys(process.env)) if (/^(AI_|MIMO_|QWEN_|DEEPSEEK_|GEMINI_|OPENAI_)/.test(key)) delete process.env[key];
  process.env.DEEPSEEK_API_KEY = "local-fixture";
  vi.mocked(prisma.aiToolSetting.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.aiRun.create).mockImplementation((async ({ data }: { data: { metadata: { fallback?: boolean } } }) => ({ id: data.metadata.fallback ? "第二次" : "第一次" })) as never);
  vi.mocked(prisma.aiRun.update).mockResolvedValue({} as never);
  called = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const { model } = JSON.parse(String(init.body)) as { model: string };
    called.push(model);
    return (upstream[called.length - 1] ?? fail(500))(init.signal);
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
  it.each([429, 503])("AI 报 HTTP %i：再试一次，学生看到的是真的客户回复", async (status) => {
    upstream = [fail(status), json(answer("我想先了解风险。"))];
    expect(await talk()).toEqual({ shown: "我想先了解风险。", saved: "我想先了解风险。", failed: null });
    expect(called).toEqual([FLASH, FLASH]);
    expect(runs()).toEqual([["第一次", "failed", `Server Overloaded (HTTP ${status})`], ["第二次", "succeeded", null]]);
  });

  it("两次都报错：告诉学生重试，不把系统编的话当成客户说的存进对话", async () => {
    upstream = [fail(503), fail(503)];
    const result = await talk();
    expect(result.failed?.message).toBe("Server Overloaded");
    expect(result).toMatchObject({ shown: "", saved: null });
    expect(JSON.stringify(result)).not.toContain(FAKE_CUSTOMER_LINE);
  });

  it("接了请求一直不回：留出时间再试一次", async () => {
    upstream = [silent, json(answer("我想先了解风险。"))];
    expect(await talk({ timeoutMs: 1500 })).toMatchObject({ saved: "我想先了解风险。", failed: null });
    expect(runs()[0]).toEqual(["第一次", "failed", "AI_TIMEOUT"]);
  });

  it("AI 返回成功但什么都没说：同样再试一次", async () => {
    upstream = [stream([]), json(answer("我想先了解风险。"))];
    expect(await talk()).toMatchObject({ saved: "我想先了解风险。", failed: null });
    expect(runs()[0]).toEqual(["第一次", "failed", "AI_EMPTY_RESPONSE"]);
  });

  it.each([
    ["话里有引号和逗号", '{"reply":"他们说\\"稳健\\"，我不太懂。",', '他们说"稳健"，我不太懂。'],
    ["话里有换行", '{"reply":"第一点。\\n第二点。",', "第一点。\n第二点。"],
    ["刚说完就断", '{"reply":"我想先了解风险。"', "我想先了解风险。"],
    ["外面包了代码框", '```json\n{"reply":"我想先了解风险。",', "我想先了解风险。"],
  ])("说完整句后断线（%s）：存下来的就是学生看到的那句", async (_name, raw, said) => {
    upstream = [stream([raw, ""], "break")];
    expect(await talk()).toEqual({ shown: said, saved: said, failed: null });
  });

  it("AI 服务自己中断、话说到一半就收尾：不把半句话存成客户的话", async () => {
    upstream = [stream(['{"reply":"我想先'], "cut"), json(answer("另一个回答。"))];
    const result = await talk();
    expect(result.failed?.message).toBe("AI_INCOMPLETE_RESPONSE");
    expect(result.saved).toBeNull();
    expect(called).toEqual([FLASH]);
  });

  it.each(['{"reply":"","mood_score":0.3}', '{"mood_score":0.3}', "{", "[MOOD: HAPPY]"])("返回里没有客户的话（%s）：再试一次，不把原始内容给学生看", async (raw) => {
    upstream = [stream([raw]), json(answer("我想先了解风险。"))];
    expect(await talk()).toEqual({ shown: "我想先了解风险。", saved: "我想先了解风险。", failed: null });
    expect(runs()[0]).toEqual(["第一次", "failed", "AI_EMPTY_RESPONSE"]);
  });

  it("没按 JSON 回、直接说话：照旧当成客户的话", async () => {
    upstream = [stream(["我想先了解风险。"])];
    expect(await talk()).toMatchObject({ saved: "我想先了解风险。", failed: null });
  });

  it("再试一次不多占学生的次数额度", async () => {
    Object.assign(process.env, { AI_RATE_LIMIT_ENABLED: "true", AI_RATE_LIMIT_MAX_PER_FEATURE: "1" });
    upstream = [fail(503), json(answer("我想先了解风险。"))];
    expect(await talk()).toMatchObject({ saved: "我想先了解风险。", failed: null });
  });

  it("客户说到一半断线：不重来，也不把半句话存成客户的话", async () => {
    upstream = [stream(['{"reply":"我想先', "了解"], "break"), json(answer("另一个回答。"))];
    const result = await talk();
    expect(result).toMatchObject({ shown: "我想先了解", saved: null });
    expect(result.failed).toBeTruthy();
    expect(called).toEqual([FLASH]);
  });

  it("只收到字段名就断线：客户还没开口，照样再试一次", async () => {
    upstream = [stream(['{"reply"'], "break"), json(answer("我想先了解风险。"))];
    expect(await talk()).toEqual({ shown: "我想先了解风险。", saved: "我想先了解风险。", failed: null });
  });

  it("客户的话已经说完、只差后面的心情分时断线：这句话照样算数", async () => {
    upstream = [stream(['{"reply":"我想先了解风险。",', '"mood_score":0.3'], "break")];
    expect(await talk()).toEqual({ shown: "我想先了解风险。", saved: "我想先了解风险。", failed: null });
    expect(called).toEqual([FLASH]);
  });

  it("说得慢但一直在说：不因为能再试一次就提前掐断", async () => {
    // 第二段在 65% 的时间点之后、总时限之前才到
    upstream = [stream(['{"reply":"我想先', '了解风险。","mood_score":0.3,"mood_label":"犹豫","student_perf":0.8}'], "end", 1150), json(answer("另一个回答。"))];
    expect(await talk({ timeoutMs: 1500 })).toMatchObject({ saved: "我想先了解风险。", failed: null });
    expect(called).toEqual([FLASH]);
  });

  it("说到一半卡住：到总时限算超时，让学生重试", async () => {
    upstream = [stream(['{"reply":"我想先'], "hang"), json(answer("另一个回答。"))];
    const result = await talk({ timeoutMs: 200 });
    expect(result.failed?.message).toBe("AI_TIMEOUT");
    expect(result.saved).toBeNull();
  });

  it("调用方没读回复流、直接要结果：同一套处理，不会一直等", async () => {
    upstream = [fail(503), json(answer("我想先了解风险。"))];
    const { meta } = await chatReplyStream("student", { transcript: [{ role: "student", text: "你好" }], scenario: "x" });
    expect(await meta()).toMatchObject({ reply: "我想先了解风险。", degraded: false });
  });
});

describe("别的功能", () => {
  const ask = (options = {}) => aiGenerateJSON("quizGrade", "u", "s", "p", z.object({ ok: z.boolean() }), 2, options);

  it("AI 服务报错：再试一次；两次都不行就报错，不多试", async () => {
    upstream = [fail(503), json('{"ok":true}')];
    await expect(ask()).resolves.toEqual({ ok: true });
    called = [];
    upstream = [];
    await expect(ask()).rejects.toThrow("Server Overloaded");
    expect(called).toEqual([FLASH, FLASH]);
  });

  it("写得慢不掐断：没有「过了 65% 就重来」", async () => {
    upstream = [() => new Promise((resolve) => setTimeout(() => resolve(json('{"ok":true}')(null) as Response), 450))];
    await expect(ask({ timeoutMs: 600 })).resolves.toEqual({ ok: true });
    expect(called).toEqual([FLASH]);
  });
});

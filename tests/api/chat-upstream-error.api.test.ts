/** POST /api/ai/chat · 流式：AI 服务报错时发 error 事件，不发 meta，也就不会给编出来的话签凭证 */
import { beforeEach, expect, it, vi } from "vitest";
import { fixtureUsers, mockAuthResult } from "../_fixtures/users";
import { buildJsonRequest } from "../_fixtures/requests";

vi.mock("@/lib/auth/guards", () => ({ requireAuth: vi.fn(), requireRole: vi.fn() }));
vi.mock("@/lib/auth/resource-access", () => ({ assertTaskInstanceReadable: vi.fn(), assertTaskReadable: vi.fn() }));
vi.mock("@/lib/services/ai.service", () => ({ chatReply: vi.fn(), chatReplyStream: vi.fn() }));
vi.mock("@/lib/services/task-version", () => ({ loadInstanceGradingTask: vi.fn(async () => null) }));
vi.mock("@/lib/services/feature-flag.service", () => ({ isFeaturePaused: vi.fn(async () => false) }));
vi.mock("@/lib/services/usage.service", () => ({ recordUsage: vi.fn(async () => true) }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { taskInstance: { findUnique: vi.fn(async () => ({ taskId: "t", createdBy: "teacher", task: { simulationConfig: { systemPrompt: null } } })) }, simulationConfig: { findUnique: vi.fn(async () => null) }, task: { findUnique: vi.fn(async () => null) } } }));

const { requireAuth } = await import("@/lib/auth/guards");
const ai = await import("@/lib/services/ai.service");
const { POST } = await import("@/app/api/ai/chat/route");

beforeEach(() => {
  vi.mocked(requireAuth).mockResolvedValue(mockAuthResult(fixtureUsers.studentA1) as never);
});

it.each([
  ["Server Overloaded", "AI_PROVIDER_ERROR", "AI 服务暂时不可用，请稍后重试"],
  ["AI_TIMEOUT", "AI_TIMEOUT", "AI 回复超时，请稍后再试"],
  ["RATE_LIMIT_EXCEEDED", "RATE_LIMIT", "请求频率超限，请稍后再试"],
])("%s", async (thrown, code, message) => {
  const meta = vi.fn();
  vi.mocked(ai.chatReplyStream).mockResolvedValue({ replyStream: (async function* () { throw new Error(thrown); yield ""; })(), meta } as never);
  const request = buildJsonRequest("/api/ai/chat", "POST", {
    taskInstanceId: "22222222-2222-4222-8222-222222222222", scenario: "s", transcript: [{ role: "student", text: "你好" }],
  });
  request.headers.set("accept", "text/event-stream");
  const response = await POST(request);
  expect(response.headers.get("X-Accel-Buffering")).toBe("no"); // 少了它，正式站的 nginx 会攒着，不再一个字一个字出
  const body = await response.text();
  expect(body).toContain(`event: error\ndata: ${JSON.stringify({ code, message })}`);
  expect(body).not.toContain("event: meta");
  expect(meta).not.toHaveBeenCalled();
});

it("对话很长也能继续聊：条数和交卷的上限一致，学生一句超过 2000 字才拦", async () => {
  vi.mocked(ai.chatReplyStream).mockResolvedValue({ replyStream: (async function* () { yield "好"; })(), meta: vi.fn(async () => ({})) } as never);
  const send = (transcript: Array<{ role: string; text: string }>) => {
    const request = buildJsonRequest("/api/ai/chat", "POST", { taskInstanceId: "22222222-2222-4222-8222-222222222222", scenario: "s", transcript });
    request.headers.set("accept", "text/event-stream");
    return POST(request);
  };
  const long = Array.from({ length: 119 }, (_, i) => ({ role: i % 2 ? "student" : "ai", text: "好" }));
  expect((await send(long)).status).toBe(200);
  // 整段都给 AI 客户看：看不到前面，它会重复问、前后说法对不上
  expect(vi.mocked(ai.chatReplyStream).mock.lastCall?.[1].transcript).toHaveLength(119);
  expect((await send([...long, ...long])).status).toBe(400);
  // 总字数和评分读得到的一样多：绕过页面塞一大段，不会整段发给 AI
  expect((await send(Array.from({ length: 20 }, () => ({ role: "ai", text: "字".repeat(1600) })))).status).toBe(400);
  expect((await send([{ role: "student", text: "字".repeat(2001) }])).status).toBe(400);
});

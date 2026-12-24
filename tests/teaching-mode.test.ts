import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db/prisma", () => ({ prisma: { aiToolSetting: { findUnique: vi.fn() }, aiRun: { create: vi.fn(), update: vi.fn() } } }));
vi.mock("ai", () => ({ generateText: vi.fn(), streamText: vi.fn() }));
vi.mock("@ai-sdk/openai", () => ({ createOpenAI: vi.fn(() => ({ chat: (model: string) => ({ model }) })) }));
import { prisma } from "@/lib/db/prisma";
import { generateText, streamText } from "ai";
import { chatReply, chatReplyStream } from "@/lib/services/ai.service";
import { buildTeachingChat, teachingContextFor } from "@/lib/learning/chat";
import { cardPlanCheck, defaultPlan, readPlan, studentInstructions, teachingPlanSchema } from "@/lib/learning/plan";
import { studentTaskView } from "@/lib/utils/student-task-view";
import { simulationConfigSchema } from "@/lib/validators/task.schema";

const card = { version: 1 as const, template: "spending_optimization" as const, monthlyIncome: 8000, monthlyExpense: 7000, targetSurplus: 1800, items: [] };
const plan = (patch: Record<string, unknown> = {}) => teachingPlanSchema.parse({ privateFacts: "问到续费时才说有重复订阅", ledger: [{ category: "奶茶", original: 600, minimum: 200 }, { category: "服饰", original: 1100, minimum: 500 }], ...patch });
const reply = (text: string, extra: Record<string, unknown> = {}) => JSON.stringify({ reply: text, mood_score: 0.3, mood_label: "犹豫", student_perf: 0.3, deviated_dimensions: ["乱写的维度", "需求分析"], ...extra });

describe("新教学模式的设置", () => {
  it("任务没打开（没有设置或设置不合法）时读出 null，照旧处理", () => {
    expect(readPlan(undefined)).toBeNull();
    expect(readPlan(null)).toBeNull();
    expect(readPlan({ ledger: [{ category: "奶茶", original: 1 }, { category: " 奶茶 ", original: 2 }] })).toBeNull();
    expect(readPlan({})).toEqual(defaultPlan());
  });

  it("给学生的要求里加上公开账本，去掉重复行", () => {
    expect(studentInstructions({ requirements: "问清预算\n问清预算" }, { dialogueRequirements: "问清预算\n确认方案" }, plan()))
      .toEqual(["问清预算", "确认方案", "月均账本（元） · 奶茶 600 元、服饰 1100 元"]);
  });

  it("和消费卡一起用时，账本要能凑出达标方案", () => {
    expect(cardPlanCheck(plan({ role: "interviewer" }), card).error).toMatch(/学生访谈客户/);
    expect(cardPlanCheck(plan({ ledger: [{ category: "房租", original: 9000 }] }), card).error).toMatch(/超过原支出/);
    // 收支差 1000，目标 1800，要省 800：奶茶最多省 400、服饰 600，两项合计 1000 够，只选一项不够
    expect(cardPlanCheck(plan(), { ...card, minItems: 2 })).toEqual({});
    expect(cardPlanCheck(plan(), card)).toEqual({ warning: expect.stringMatching(/部分组合无法达到目标/) });
    expect(cardPlanCheck(plan(), { ...card, maxItems: 1 }).error).toMatch(/最多节省 600 元/);
  });

  it("老师端校验接受 null（关掉）；已发布任务的快照编辑不能改这项", () => {
    expect(simulationConfigSchema.safeParse({ scenario: "s", openingLine: "o", teachingPlan: null }).success).toBe(true);
    expect(simulationConfigSchema.safeParse({ scenario: "s", openingLine: "o", teachingPlan: { mode: "exam" } }).success).toBe(false);
  });

  it("学生拿到的任务里看不到角色掌握的事实和最低预算", () => {
    const view = studentTaskView({ simulationConfig: { teachingPlan: plan(), dialogueRequirements: "问清预算" } });
    expect(view.simulationConfig.dialogueRequirements).toBe("问清预算"); // 新教学模式把它当题目要求显示给学生
    expect(JSON.stringify(view)).not.toContain("重复订阅");
    expect(JSON.stringify(view)).not.toContain("minimum");
    expect(readPlan(view.simulationConfig.teachingPlan)?.ledger[0]).toEqual({ category: "奶茶", original: 600 });
  });
});

describe("新教学模式的对话提示词", () => {
  const teaching = teachingContextFor({ taskName: "预算访谈", requirements: "核对频次", scoringCriteria: [{ description: "具体询问" }] }, { studentCard: card }, plan());
  it("带上核定事实、要求、维度说明和卡片原账；长对话保留开场", () => {
    const p = buildTeachingChat({
      scenario: "测试", objectives: ["需求分析"], messageType: "user_message", teaching,
      transcript: [{ role: "ai", text: "开场白" }, ...Array(60).fill({ role: "student", text: "嗯" })],
    });
    for (const text of ["问到续费时才说有重复订阅", "核对频次", "具体询问", "月收入8000", "奶茶"]) expect(p.systemPrompt).toContain(text);
    expect(p.userPrompt).toContain("开场白");
    expect(p.version).toBe("simulation-dialogue-v4");
  });
  it("学生在了解情况时，要求客户只答所问", () => {
    const p = buildTeachingChat({ scenario: "s", objectives: [], messageType: "user_message", teaching, transcript: [{ role: "student", text: "请问你每月奶茶花多少？" }] });
    expect(p.systemPrompt).toContain("不得向学生反问他自己的情况");
    const card = buildTeachingChat({ scenario: "s", objectives: [], messageType: "card_submission", cardText: "卡片", teaching, transcript: [] });
    expect(card.systemPrompt).toContain("card_verdict");
  });
});

describe("对话服务：只有打开的任务走新教学模式", () => {
  const original = { ...process.env };
  beforeEach(() => {
    vi.resetAllMocks();
    for (const key of Object.keys(process.env)) if (/^(AI_|MIMO_|QWEN_|DEEPSEEK_|GEMINI_|OPENAI_)/.test(key)) delete process.env[key];
    process.env.MIMO_API_KEY = "mock";
    process.env.DEEPSEEK_API_KEY = "mock";
    vi.mocked(prisma.aiToolSetting.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.aiRun.create).mockResolvedValue({ id: "run" } as never);
    vi.mocked(prisma.aiRun.update).mockResolvedValue({} as never);
  });
  afterEach(() => { process.env = { ...original }; });
  const base = { scenario: "咨询", objectives: ["需求分析"], transcript: [{ role: "ai", text: "你好" }, { role: "student", text: "请问你每月奶茶花多少？" }] };
  const teaching = (mode: "practice" | "assessment" = "practice") => teachingContextFor({ taskName: "访谈", scoringCriteria: [] }, {}, plan({ mode }));

  it("没打开：用默认的客户，不受新教学模式影响", async () => {
    vi.mocked(generateText).mockResolvedValue({ text: reply("我每月奶茶大概600元。那你自己每月花多少？"), usage: {} } as never);
    const out = await chatReply("u", base);
    const call = vi.mocked(generateText).mock.calls[0][0] as { system: string; temperature: number };
    expect(call.temperature).toBe(0.5);
    expect(call.system).not.toContain("核定事实");
    expect(out.reply).toBe("我每月奶茶大概600元。那你自己每月花多少？");
    expect(out.deviatedDimensions).toEqual(["乱写的维度", "需求分析"]);
  });

  it("打开：用新提示词和 0.35 温度，客户不反问学生，偏离维度只认评分维度", async () => {
    vi.mocked(generateText).mockResolvedValue({ text: reply("我每月奶茶大概600元。那你自己每月花多少在饮品上？"), usage: {} } as never);
    const out = await chatReply("u", { ...base, teaching: teaching() });
    const call = vi.mocked(generateText).mock.calls[0][0] as { system: string; temperature: number };
    expect(call.temperature).toBe(0.35);
    expect(call.system).toContain("问到续费时才说有重复订阅");
    expect(out.reply).toBe("我每月奶茶大概600元。");
    expect(out.deviatedDimensions).toEqual(["需求分析"]);
    expect(vi.mocked(prisma.aiRun.create).mock.calls[0][0].data.promptVersion).toBe("simulation-dialogue-v4");
  });

  it("老师在工作台设了温度时仍以设置为准", async () => {
    vi.mocked(prisma.aiToolSetting.findUnique).mockResolvedValue({ temperature: 0.6 } as never);
    vi.mocked(generateText).mockResolvedValue({ text: reply("好的。"), usage: {} } as never);
    await chatReply("u", { ...base, teaching: teaching() });
    expect((vi.mocked(generateText).mock.calls[0][0] as { temperature: number }).temperature).toBe(0.6);
  });

  it("考核模式不给学习提示；练习模式照常给", async () => {
    const transcript = [{ role: "ai", text: "你好" }, ...Array(3).fill(0).flatMap(() => [{ role: "student", text: "嗯" }, { role: "ai", text: "嗯" }])];
    vi.mocked(generateText).mockImplementation((async ({ system }: { system?: string }) =>
      ({ text: system?.includes("Socratic") ? '{"hint":"想想客户的应急需求"}' : reply("好的。"), usage: {} })) as never);
    const assessment = await chatReply("u", { ...base, transcript, teaching: teaching("assessment") });
    expect(assessment.hintTriggered).toBe(false);
    expect(vi.mocked(generateText)).toHaveBeenCalledTimes(1);
    const practice = await chatReply("u", { ...base, transcript, teaching: teaching("practice") });
    expect(vi.mocked(generateText).mock.calls.length).toBeGreaterThan(2);
    expect(practice.deviatedDimensions).toEqual(["需求分析"]);
  });

  it("打开时 JSON 生成失败不走纯文本兜底（会丢掉角色分工），让学生重发", async () => {
    vi.mocked(generateText).mockResolvedValue({ text: "不是 JSON", usage: {} } as never);
    await expect(chatReply("u", { ...base, teaching: teaching() })).rejects.toThrow();
    vi.mocked(generateText).mockResolvedValue({ text: "不是 JSON", usage: {} } as never);
    expect((await chatReply("u", base)).reply).toBe("不是 JSON");
  });

  it("流式：了解情况时先只显示第一句，收尾去掉反问", async () => {
    const full = reply("我每月奶茶大概600元。那你自己每月花多少在饮品上？");
    vi.mocked(streamText).mockReturnValue({ textStream: (async function* () { for (let i = 0; i < full.length; i += 5) yield full.slice(i, i + 5); })(), totalUsage: Promise.resolve({}) } as never);
    const stream = await chatReplyStream("u", { ...base, teaching: teaching() });
    const chunks: string[] = [];
    for await (const chunk of stream.replyStream) chunks.push(chunk);
    expect(chunks.join("")).toBe("我每月奶茶大概600元。");
    expect((await stream.meta()).reply).toBe("我每月奶茶大概600元。");
    expect((vi.mocked(streamText).mock.calls[0][0] as { temperature: number }).temperature).toBe(0.35);
  });

  it("流式：打开时收尾校验失败不走兜底文字（会带着反问当成正常回复），让学生重发；没打开照旧兜底", async () => {
    const bad = reply("我每月奶茶大概600元。那你自己每月花多少在饮品上？", { mood_label: "不存在的情绪" });
    const streamOf = () => ({ textStream: (async function* () { yield bad; })(), totalUsage: Promise.resolve({}) });
    vi.mocked(streamText).mockReturnValue(streamOf() as never);
    const opened = await chatReplyStream("u", { ...base, teaching: teaching() });
    for await (const chunk of opened.replyStream) void chunk;
    await expect(opened.meta()).rejects.toThrow();
    vi.mocked(streamText).mockReturnValue(streamOf() as never);
    const legacy = await chatReplyStream("u", base);
    for await (const chunk of legacy.replyStream) void chunk;
    expect(await legacy.meta()).toMatchObject({ degraded: true, reply: "我每月奶茶大概600元。那你自己每月花多少在饮品上？" });
  });
});

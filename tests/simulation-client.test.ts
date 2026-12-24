/** AI 客户围着老师要看的几条聊、聊够就收：提示词里该有什么、程序数的数、什么时候算收尾 */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db/prisma", () => ({
  prisma: { aiToolSetting: { findUnique: vi.fn() }, aiRun: { create: vi.fn(), update: vi.fn() }, taskInstance: { findUnique: vi.fn() }, courseKnowledgeSource: { findMany: vi.fn() } },
}));
vi.mock("ai", () => ({ generateText: vi.fn(), streamText: vi.fn() }));
vi.mock("@ai-sdk/openai", () => ({ createOpenAI: vi.fn(() => ({ chat: (model: string) => ({ model }) })) }));
vi.mock("@/lib/services/feature-flag.service", () => ({ isFeaturePaused: vi.fn(async () => false) }));
import { generateText } from "ai";
import { buildSimulationChatPrompt, type ClientBrief, type SimulationChatOpts } from "@/lib/ai/prompts/simulation-chat";
import { prisma } from "@/lib/db/prisma";
import { chatReply } from "@/lib/services/ai.service";
import { isFeaturePaused } from "@/lib/services/feature-flag.service";
import { loadClientBrief } from "@/lib/simulation/client-brief";
import type { GradingTask } from "@/lib/services/task-version";
import { clientPersona, isOldDefault } from "@/lib/simulation/client-persona";
import { clientQuestions, closingNote, hasClosed } from "@/lib/simulation/client-questions";

const WRAPPER = "你是一个金融理财场景中的模拟客户。请按照以下角色设定进行对话：\n\n{scenario}";
/** 以前向导原样存进每个任务的三段（2026 年 2 月到 12 月没变过） */
const OLD = {
  核心人设: `你是一个普通人，对理财知识了解不多，但愿意学习和听取专业建议。
你有自己的顾虑和偏好，但你不是一个"油盐不进"的人。当理财经理给出合理解释时，你会逐渐理解和接受。
你会主动提出与对话目标相关的问题，推动对话朝有意义的方向发展。`,
  对话风格: `用中文回复，语气自然，像真实客户聊天一样。不要使用 Markdown 符号或列表格式。
每条回复 2-4 句话。可以分享自己的想法、提出疑问、或回应理财经理的建议。
当理财经理解释得好时，表示认可并追问更深入的问题。
当理财经理说得不清楚时，礼貌地请求进一步解释，而不是直接拒绝。
不要一味表达不信任或完全拒绝风险。你是来寻求帮助的，不是来刁难人的。`,
  禁止行为: `不要暴露你是 AI 或模拟角色。
不要重复理财经理刚说过的话。
不要无端制造对抗或拒绝所有建议。`,
};
const stored = (sections: Record<string, string>) => [WRAPPER, ...Object.entries(sections).map(([title, text]) => `【${title}】\n${text}`)].join("\n\n");

const brief: ClientBrief = {
  requirements: ["问清用钱时间"], criteria: [{ name: "建议合适", description: "讲清风险" }, { name: "沟通表达" }],
  taskDescription: "给出配置", course: "个人理财 · 投资规划", concepts: ["应急金"],
};
const student = (text: string) => ({ role: "student", text });
const client = (text: string, marks: { end?: boolean; handIn?: boolean; objected?: boolean } = {}) => ({ role: "ai", text, ...marks });
const opts = (patch: Partial<SimulationChatOpts> = {}): SimulationChatOpts =>
  ({ scenario: "王女士 45 岁", objectives: ["建议合适", "沟通表达"], brief, messageType: "user_message", transcript: [client("你好，怎么打理？"), student("您好")], ...patch });

describe("老师写的人设和系统默认", () => {
  it("老任务里存着的默认三段，和新任务没写人设一样：客户完全相同", () => {
    expect(clientPersona(stored(OLD))).toBe(clientPersona(null));
    expect(buildSimulationChatPrompt(opts({ systemPrompt: stored(OLD) }))).toEqual(buildSimulationChatPrompt(opts()));
  });

  it("2 到 4 月建的任务，默认三段后面还多存了一段情绪标签：一样当没写", () => {
    const tail = "\n\n【情绪标签】\n在每条回复末尾附加：[MOOD: HAPPY|NEUTRAL|CONFUSED|SKEPTICAL|ANGRY]\n- HAPPY: 满意\n- ANGRY: 生气";
    expect(clientPersona(stored(OLD) + tail)).toBe(clientPersona(null));
  });

  it("只改过一段：留下改过的，去掉没改过的；没写核心人设就补系统默认的", () => {
    const own = "脾气急，怕家里知道。\n\n说话短。";
    expect(clientPersona(stored({ ...OLD, 核心人设: own }))).toBe(stored({ 核心人设: own }));
    const rules = { 禁止行为: `${OLD.禁止行为}\n不说粗话。` };
    expect(clientPersona(stored({ ...OLD, ...rules }))).toBe(`${clientPersona(null)}\n\n【禁止行为】\n${rules.禁止行为}`);
    expect(clientPersona("你是老王，场景：{scenario}")).toBe("你是老王，场景：{scenario}"); // 老师整个自己写的，一字不动
    expect([isOldDefault(`${OLD.对话风格}\n`), isOldDefault("短句。")]).toEqual([true, false]);
  });

  it("新规矩排在老师的人设后面，写明冲突时照新规矩", () => {
    const { systemPrompt } = buildSimulationChatPrompt(opts({ systemPrompt: stored({ 核心人设: "追问到底" }) }));
    expect(systemPrompt.indexOf("追问到底")).toBeLessThan(systemPrompt.indexOf("【怎么聊】和上面的角色设定有冲突时，照这里"));
  });
});

describe("提示词里的考点和计数", () => {
  it("要问的只有对话要求和评分标准；课程、章节、概念只用来看懂", () => {
    const { systemPrompt } = buildSimulationChatPrompt(opts());
    const [ask, context] = systemPrompt.split("【老师要看的】")[1].split("【怎么聊】")[0].split("下面这些只用来看懂");
    for (const text of ["- 问清用钱时间", "- 建议合适：讲清风险", "- 沟通表达"]) expect(ask).toContain(text);
    for (const text of ["给出配置", "个人理财 · 投资规划", "应急金"]) expect(context).toContain(text);
  });

  it("数客户自己问了几句，开场白不算；告诉它还剩几句，满 5 句就不能再问", () => {
    const asked = (n: number) => [client("怎么打理？"), ...Array.from({ length: n }, (_, i) => [student("嗯"), client(`这个${i}呢？`)]).flat(), student("好")];
    expect(clientQuestions(asked(3))).toEqual(["这个0呢？", "这个1呢？", "这个2呢？"]);
    // 把学生的话重复一遍、不用回答的不算，不然几句「2592？」就把五句用完了
    expect(clientQuestions([client("怎么打理？"), student("您好？"), client("2592？房租从2200砍到500？这么多啊。那手续费和利息是一回事吗？")])).toEqual(["那手续费和利息是一回事吗？"]);
    expect(buildSimulationChatPrompt(opts({ transcript: asked(2) })).userPrompt).toContain("你前面问过：“这个0呢？”“这个1呢？”。这几样都不再问");
    expect(buildSimulationChatPrompt(opts({ transcript: asked(3) })).userPrompt).toContain("还剩 2 句");
    // 问满了：给过建议、能接受才收，不催着他在学生还没给建议、或者方案接受不了的时候走；还没看到方案的，请他发来
    const full = { transcript: asked(5), brief: { ...brief, handIn: "资产配置" } };
    expect(buildSimulationChatPrompt(opts({ transcript: asked(5) })).userPrompt).toContain("不能再问了。该给的建议他给过了、你也能接受（没要他给建议的，不用等），就收，end 填 true；该给还没给，或者你接受不了，就只回应，先不收。");
    expect(buildSimulationChatPrompt(opts(full)).userPrompt).toContain("不能再问了。他讲完了，就请他把方案发给你看看。");
    expect(buildSimulationChatPrompt(opts({ ...full, messageType: "config_submission", allocations: [] })).userPrompt).toContain("或者你接受不了，就只回应，先不收");
  });

  it("要交方案的任务：没看到就说不能收；交过一次就算看到，中间夹着没得到回复的学生话也认得", () => {
    const task = { brief: { ...brief, handIn: "资产配置" } };
    expect(buildSimulationChatPrompt(opts(task)).userPrompt).toContain("对方还没把资产配置发给你看，现在不能收");
    const after = buildSimulationChatPrompt(opts({ ...task, transcript: [client("你好"), student("这句没得到回复"), client("股票少一点好", { handIn: true }), student("行")] })).userPrompt;
    expect(after).not.toContain("现在不能收");
    expect(after).toContain("（理财经理把资产配置发给你看）\n客户: 股票少一点好");
  });

  it("提交配置那一轮不再叫客户追问", () => {
    const p = buildSimulationChatPrompt(opts({ messageType: "config_submission", allocations: [{ label: "配置", items: [{ label: "股票", value: 60 }] }] }));
    expect(p.userPrompt).toContain("股票: 60%");
    expect(p.systemPrompt + p.userPrompt).not.toContain("追问深层");
  });
});

describe("收尾由程序记", () => {
  const says = (extra: Record<string, unknown>) =>
    vi.mocked(generateText).mockResolvedValue({ text: JSON.stringify({ left: "无", reply: "行，我回去就办，谢谢你。", mood_score: 0.1, mood_label: "平静", student_perf: 0.2, deviated_dimensions: [], ...extra }), usage: {} } as never);
  const long = [client("你好"), student("一"), client("嗯"), student("二"), client("嗯"), student("三")];
  beforeEach(() => { vi.clearAllMocks(); process.env.DEEPSEEK_API_KEY = "local-fixture"; });

  it("客户说收就收，这时学习伙伴不再提示", async () => {
    says({ end: true });
    expect(await chatReply("u", { scenario: "s", transcript: long, brief })).toMatchObject({ end: true, hintTriggered: false });
    expect(generateText).toHaveBeenCalledTimes(1);
    says({});
    const open = await chatReply("u", { scenario: "s", transcript: long, brief });
    expect(open.end).toBeUndefined();
    expect(vi.mocked(generateText).mock.calls.length).toBeGreaterThan(2); // 没收：学生这句答得差，照旧去要提示
  });

  it("要交方案的任务，没看到方案不算收；看到以后算", async () => {
    says({ end: true });
    const task = { scenario: "s", transcript: long.slice(0, 2), brief: { ...brief, handIn: "资产配置" } };
    expect((await chatReply("u", task)).end).toBeUndefined();
    expect((await chatReply("u", { ...task, messageType: "config_submission", allocations: [] })).end).toBe(true);
    expect((await chatReply("u", { ...task, transcript: [...task.transcript, client("看过了", { handIn: true }), student("行")] })).end).toBe(true);
  });

  it("嘴上收了、却还在问，不算收：学生还没来得及答", async () => {
    says({ end: true, reply: "就按这个来。不过万一还不上怎么办？" });
    expect((await chatReply("u", { scenario: "s", transcript: long, brief })).end).toBeUndefined();
  });

  it("对刚交来的配置或卡片还有意见，就不算收；收过以后又交了一版不行的，也不算收着", async () => {
    const closed = [...long.slice(0, 4), client("谢谢你", { end: true }), student("再看一版")];
    for (const messageType of ["config_submission", "card_submission"] as const) {
      for (const transcript of [long, closed]) {
        const send = { scenario: "s", transcript, brief, messageType, allocations: [], cardText: "卡" };
        says({ end: true, card_verdict: "objection" });
        expect((await chatReply("u", send)).end).toBeUndefined();
        expect((vi.mocked(generateText).mock.lastCall![0] as { prompt: string }).prompt).not.toContain("你已经道过谢");
        says({ end: true, card_verdict: "confirmed" });
        expect((await chatReply("u", send)).end).toBe(true);
      }
    }
    // 收过以后又交一版：客户没说收，就不因为以前收过而算收
    says({ end: false, card_verdict: "confirmed" });
    expect((await chatReply("u", { scenario: "s", transcript: closed, brief, messageType: "config_submission", allocations: [] })).end).toBeUndefined();
    // 中间有一句没带上记号（降级回复）也还算收着；又看了一版、没同意，才不算
    expect([hasClosed(closed), hasClosed([...closed, client("好的")]), hasClosed([...closed, client("这版不行", { handIn: true })])]).toEqual([true, true, false]);
  });

  it("客户没同意方案、后来只是口头说好了：页面先提醒改方案，不催着交卷", async () => {
    for (const messageType of ["config_submission", "card_submission"] as const) {
      const send = { scenario: "s", transcript: long, brief, messageType, allocations: [], cardText: "卡" };
      says({ card_verdict: "objection" });
      expect((await chatReply("u", send)).cardVerdict).toBe("objection"); // 页面靠它记下 objected
    }
    const rejected = [...long, client("六成股票我睡不着", { handIn: true, objected: true })];
    const agreed = client("这版行，谢谢你", { handIn: true, end: true });
    const talk = [...rejected, student("发错了，我重发"), client("那就按说好的来，谢谢你", { end: true })];
    expect(closingNote(rejected)).toBeUndefined();
    expect(closingNote(talk)).toBe("客户没有别的问题了。说好要改的，先在方案里改好再交卷");
    // 真的改好再发、客户同意了；看过就同意的；不用交方案的：照旧
    for (const ok of [[...talk, agreed], [...long, agreed], [...long, client("谢谢你", { end: true })]]) expect(closingNote(ok)).toBe("客户没有别的问题了，没有要补充的就可以交卷");
  });

  it("收过以后学生还想说：一直算收了，告诉客户只简短回应", async () => {
    says({ end: false });
    const transcript = [client("你好"), student("一"), client("谢谢你", { end: true }), student("还有一点")];
    expect((await chatReply("u", { scenario: "s", transcript, brief })).end).toBe(true);
    expect((vi.mocked(generateText).mock.calls[0][0] as { prompt: string }).prompt).toContain("你已经道过谢、收住了");
  });
});

describe("考点从发布的任务里现取", () => {
  const card = { template: "spending_optimization", version: 1, monthlyIncome: 8000, monthlyExpense: 7000, targetSurplus: 1800, items: [{ category: "奶茶", original: 600 }, {}] };
  const task = (config: object = {}, patch: object = {}) =>
    ({ requirements: "描述", scoringCriteria: [{ id: "1", name: "需求", description: "问清", maxPoints: 10 }], allocationSections: [], simulationConfig: { dialogueRequirements: "一\n\n 二 ", ...config }, ...patch }) as unknown as GradingTask;
  beforeEach(() => {
    vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({ courseId: "c", chapterId: "ch", sectionId: "s", course: { courseTitle: "个人理财" }, chapter: { title: "第三章" }, section: null } as never);
    vi.mocked(prisma.courseKnowledgeSource.findMany).mockResolvedValue([{ conceptTags: ["结余", "储蓄"] }, { conceptTags: ["结余"] }] as never);
    vi.mocked(isFeaturePaused).mockResolvedValue(false);
  });

  it("对话要求一行一条，评分标准带说明，加上课程章节和这一节的概念", async () => {
    expect(await loadClientBrief("i", task())).toEqual({
      requirements: ["一", "二"], criteria: [{ name: "需求", description: "问清" }], taskDescription: "描述",
      course: "个人理财 · 第三章", concepts: ["结余", "储蓄"], handIn: undefined, account: undefined,
    });
    expect(vi.mocked(prisma.courseKnowledgeSource.findMany).mock.lastCall?.[0]?.where).toEqual({ sectionId: "s", status: "ready" });
  });

  it("没放进章节的任务不拿整门课的概念", async () => {
    vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue({ courseId: "c", chapterId: null, sectionId: null, course: { courseTitle: "个人理财" } } as never);
    expect((await loadClientBrief("i", task())).concepts).toEqual([]);
  });

  it("学生要交的是消费优化卡还是资产配置；卡片停用时按没有卡片算", async () => {
    const sections = (items: object[]) => task({}, { allocationSections: [{ label: "配置", items }] });
    expect((await loadClientBrief("i", sections([{ label: "股票" }]))).handIn).toBe("资产配置");
    expect((await loadClientBrief("i", sections([]))).handIn).toBeUndefined(); // 只有组名、没有项目：学生交不了，不能一直等
    expect(await loadClientBrief("i", task({ studentCard: card }))).toMatchObject({ handIn: "消费优化卡", account: "每月收入 8000 元，支出 7000 元，想做到每月结余 1800 元；其中 奶茶 600 元。" });
    vi.mocked(isFeaturePaused).mockResolvedValue(true);
    expect(await loadClientBrief("i", task({ studentCard: card }))).toMatchObject({ handIn: undefined, account: undefined });
  });
});

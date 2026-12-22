import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db/prisma", () => ({ prisma: { aiToolSetting: { findUnique: vi.fn() }, aiRun: { create: vi.fn(), update: vi.fn() } } }));
vi.mock("ai", () => ({ generateText: vi.fn(), streamText: vi.fn() }));
vi.mock("@ai-sdk/openai", () => ({ createOpenAI: vi.fn(() => ({ chat: (model: string) => ({ model }) })) }));
import { prisma } from "@/lib/db/prisma";
import { generateText } from "ai";
import { evaluateSimulation } from "@/lib/services/ai.service";
import { stripSubmissionForStudent } from "@/lib/services/submission.service";
import { parsePoints, readDecision } from "@/lib/learning/points";
import { buildReviewPacket, buildTeachingReview, collectValidMarks, resolveMarks } from "@/lib/learning/review";
import { rubricPlanCheck, teachingPlanSchema } from "@/lib/learning/plan";
import { evidenceSource } from "@/lib/learning/evidence-label";

const checklist = "10分｜提出两项建议\n15分｜解释选择的依据";
const plan = (patch: Record<string, unknown> = {}) => teachingPlanSchema.parse({ ledger: [{ category: "奶茶", original: 600 }], ...patch });
const transcript = [
  { role: "ai", text: "我想每月多存点钱。" },
  { role: "student", text: "请问你每月奶茶花多少？" },
  { role: "ai", text: "大概600元。[MOOD:犹豫]" },
  { role: "student", text: "建议把奶茶降到300元，再取消重复订阅。" },
  { role: "ai", text: "好，我试试。" },
];
const rubric = [
  { id: "c1", name: "需求分析", description: "问清客户的开销", maxPoints: 10 },
  { id: "c2", name: "建议", description: checklist, maxPoints: 25 },
];
const packet = (p = plan(), r = rubric, t = transcript, assets?: unknown) => buildReviewPacket({ plan: p, transcript: t, rubric: r, assets });

describe("逐点清单（取自 02）", () => {
  it("清单写错退回 null，整段描述照旧", () => {
    expect(parsePoints("说出理由给10分", 10)).toEqual([]);
    expect(parsePoints(checklist, 26)).toBeNull();
    expect(parsePoints(checklist, 25)).toHaveLength(2);
    expect(parsePoints("20分｜同一项\n5分｜同一项", 25)).toBeNull();
  });
  it("只按老师写的分值给分，不信模型给的总分", () => {
    const points = parsePoints(checklist, 25)!;
    const item = { criterionId: "c2", score: 25, comment: "解释不足", decisions: [{ point: 1, met: true, sources: ["T4"] }, { point: 2, met: false, sources: [] }] };
    expect(readDecision(points, item)?.score).toBe(10);
    expect(readDecision(points, { ...item, decisions: [item.decisions[0], item.decisions[0]] })).toBeNull();
    // 判了做到却没给证据编号
    expect(readDecision(points, { ...item, decisions: [{ point: 1, met: true, sources: [] }, item.decisions[1]] })).toBeNull();
  });
  it("出题时就拦下写错的清单", () => {
    expect(rubricPlanCheck(rubric)).toBeUndefined();
    expect(rubricPlanCheck([{ name: "建议", description: checklist, maxPoints: 20 }])).toContain("各行分数加起来等于 20 分");
    expect(rubricPlanCheck([{ name: "", description: checklist, maxPoints: 20 }])).toBeUndefined();
  });
});

describe("核对模型给的分项", () => {
  const good = { criterionId: "c1", score: 8, comment: "问了奶茶开销", sources: ["T2"] };
  const decision = { criterionId: "c2", comment: "解释不足", decisions: [{ point: 1, met: true, sources: ["T4"] }, { point: 2, met: false, sources: [] }] };

  it("编号存在、正分有学生发言的分项通过；逐点维度由程序加分", () => {
    const p = packet();
    const { valid, missing } = collectValidMarks(p, { feedback: "整体", rubricBreakdown: [good, decision] });
    expect(missing).toHaveLength(0);
    const out = resolveMarks(p, { feedback: "整体", rubricBreakdown: valid });
    expect(out.totalScore).toBe(18);
    expect(out.maxScore).toBe(35);
    expect(out.reviewReasons).toEqual([]);
    expect(out.rubricBreakdown[0].evidence[0]).toMatchObject({ sourceId: "T2", role: "student", studentText: "请问你每月奶茶花多少？" });
    expect(out.rubricBreakdown[1].comment).toContain("1 · 提出两项建议 10/10");
  });

  it("编造的编号、只引用对方的话、超出满分、缺项或重复都不采纳", () => {
    const p = packet();
    const bad = [
      { ...good, sources: ["T99"] },
      { ...good, sources: ["T3"] },
      { ...good, score: 11 },
    ];
    for (const row of bad) expect(collectValidMarks(p, { feedback: "x", rubricBreakdown: [row, decision] }).missing.map((c) => c.id)).toEqual(["c1"]);
    expect(collectValidMarks(p, { feedback: "x", rubricBreakdown: [decision] }).missing.map((c) => c.id)).toEqual(["c1"]);
    expect(collectValidMarks(p, { feedback: "x", rubricBreakdown: [good, good, decision] }).missing.map((c) => c.id)).toEqual(["c1"]);
    // 逐点维度按普通分数给：不采纳
    expect(collectValidMarks(p, { feedback: "x", rubricBreakdown: [good, { criterionId: "c2", score: 20, comment: "好", sources: ["T4"] }] }).missing.map((c) => c.id)).toEqual(["c2"]);
    // 零分不需要证据
    expect(collectValidMarks(p, { feedback: "x", rubricBreakdown: [{ ...good, score: 0, sources: [] }, decision] }).missing).toHaveLength(0);
  });

  it("老师指定的证据：学生原话 / 双方访谈 / 最终配置", () => {
    const r = [{ id: "c1", name: "需求分析", description: "问清开销", maxPoints: 10 }];
    const assets = { sections: [{ label: "配置", items: [{ label: "存款", value: 60 }] }] };
    const withRule = (require: string) => packet(plan({ proofRules: [{ criterion: "需求分析", require }] }), r, transcript, assets);
    const check = (require: string, sources: string[]) =>
      collectValidMarks(withRule(require), { feedback: "x", rubricBreakdown: [{ criterionId: "c1", score: 5, comment: "有", sources }] }).missing.length;
    expect(check("student", ["ASSETS"])).toBe(1);
    expect(check("student", ["T2"])).toBe(0);
    // 访谈：学生的话 + 对方的回答，开场白不算
    expect(check("pair", ["T2"])).toBe(1);
    expect(check("pair", ["T2", "T1"])).toBe(1);
    expect(check("pair", ["T2", "T3"])).toBe(0);
    expect(check("assets", ["T2"])).toBe(1);
    expect(check("assets", ["ASSETS"])).toBe(0);
    const out = resolveMarks(withRule("assets"), { feedback: "x", rubricBreakdown: [{ criterionId: "c1", score: 5, comment: "有", sources: ["ASSETS"] }] });
    expect(out.rubricBreakdown[0].evidence[0]).toMatchObject({ sourceId: "ASSETS", role: "assets", studentText: "最终资产配置" });
  });

  it("模型自己拿不准、没有学生发言、对话过长：列出原因交老师", () => {
    const p = packet();
    const out = resolveMarks(p, { feedback: "x", rubricBreakdown: [{ ...good, uncertain: true }] });
    expect(out.reviewReasons).toEqual(["需求分析需老师核对（评分时拿不准或证据不全）"]);
    expect(packet(plan(), rubric, [{ role: "ai", text: "你好" }]).reviewReasons).toContain("缺少学生发言");
    const long = packet(plan(), rubric, [{ role: "student", text: "很长".repeat(30000) }]);
    expect(long.oversized).toBe(true);
    expect(long.reviewReasons).toContain("对话超过完整评阅范围，需老师通读原始记录");
  });

  it("评分提示词：逐点维度、证据要求、开场白和 MOOD 标记都按编号交给模型，不带角色私密事实", () => {
    const p = packet(plan({ privateFacts: "老师私下设定", proofRules: [{ criterion: "需求分析", require: "pair" }] }));
    const prompt = buildTeachingReview(p, { taskName: "访谈", scenario: "存钱", strictnessLevel: "MODERATE" });
    expect(prompt.version).toBe("simulation-checklist-v1");
    expect(prompt.systemPrompt).toContain('逐点判断 [[1,"提出两项建议"],[2,"解释选择的依据"]]');
    expect(prompt.systemPrompt).toContain("正分必须列出以下证据：学生发言和非开场的对方回应");
    expect(prompt.systemPrompt).toContain('月均账本 [{"category":"奶茶","original":600}]');
    expect(prompt.systemPrompt + prompt.userPrompt).not.toContain("老师私下设定");
    expect(prompt.userPrompt).toContain('"id":"T3","role":"ai","text":"大概600元。"');
    const prose = buildTeachingReview(packet(plan(), [rubric[0]]), { taskName: "访谈", scenario: "存钱", strictnessLevel: "MODERATE" });
    expect(prose.version).toBe("simulation-evidence-v3");
  });

  it("评分依据显示编号和来源；原来的评分依据不加前缀", () => {
    expect(evidenceSource({ sourceId: "T4", role: "student" })).toBe("T4 学生 ");
    expect(evidenceSource({ sourceId: "T3", role: "ai" })).toBe("T3 对话方 ");
    expect(evidenceSource({ sourceId: "ASSETS", role: "assets" })).toBe("配置 ");
    expect(evidenceSource({})).toBe("");
  });
});

describe("评分服务：只有打开新教学模式的任务换评分方式", () => {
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
  const base = { taskName: "访谈", scenario: "存钱", strictnessLevel: "MODERATE", transcript, rubric: rubric.map((r) => ({ ...r, description: r.description })) };
  const answer = (rows: unknown[]) => ({ text: JSON.stringify({ feedback: "整体不错", rubricBreakdown: rows, conceptTags: ["预算"] }), usage: {} }) as never;
  const c1 = { criterionId: "c1", score: 8, comment: "问了奶茶开销", sources: ["T2"] };
  const c2 = { criterionId: "c2", comment: "解释不足", decisions: [{ point: 1, met: true, sources: ["T4"] }, { point: 2, met: false, sources: [] }] };

  /** 写给老师的提醒留在库里给老师看，公布后学生看不到；真的点评照常给 */
  const seenByStudent = (out: Awaited<ReturnType<typeof evaluateSimulation>>) => {
    const { feedback, rubricBreakdown } = out;
    const seen = stripSubmissionForStudent({ status: "graded", releasedAt: new Date(), score: out.totalScore, maxScore: out.maxScore, simulationSubmission: { evaluation: { feedback, rubricBreakdown } } });
    expect(JSON.stringify({ feedback, rubricBreakdown })).toMatch(/教师/);
    expect(JSON.stringify(seen)).not.toMatch(/老师|教师/);
    const kept = rubricBreakdown.map((item) => item.comment).filter((comment) => !comment.includes("教师"));
    expect(seen.simulationSubmission.evaluation.rubricBreakdown.map((item) => item.comment).filter(Boolean)).toEqual(kept);
  };

  it("打开：温度 0.1、按编号证据评分，全部核对通过就不需要复核", async () => {
    vi.mocked(generateText).mockResolvedValue(answer([c1, c2]));
    const out = await evaluateSimulation("u", { ...base, teaching: { plan: plan() } });
    expect(vi.mocked(generateText)).toHaveBeenCalledTimes(1);
    const call = vi.mocked(generateText).mock.calls[0][0] as { temperature: number; system: string };
    expect(call.temperature).toBe(0.1);
    expect(call.system).toContain("逐点判断");
    expect(vi.mocked(prisma.aiRun.create).mock.calls[0][0].data.promptVersion).toBe("simulation-checklist-v1");
    expect(out).toMatchObject({ totalScore: 18, maxScore: 35, feedback: "整体不错", reviewReasons: [], conceptTags: ["预算"] });
  });

  it("工作台设了温度就用工作台的", async () => {
    vi.mocked(prisma.aiToolSetting.findUnique).mockResolvedValue({ temperature: 0.4 } as never);
    vi.mocked(generateText).mockResolvedValue(answer([c1, c2]));
    await evaluateSimulation("u", { ...base, teaching: { plan: plan() } });
    expect((vi.mocked(generateText).mock.calls[0][0] as { temperature: number }).temperature).toBe(0.4);
  });

  it("不合格的维度只重问一次；仍不合格给 0 分并交老师补评", async () => {
    vi.mocked(generateText)
      .mockResolvedValueOnce(answer([{ ...c1, sources: ["T99"] }, c2]))
      .mockResolvedValueOnce(answer([{ ...c1, sources: ["T3"] }]));
    const out = await evaluateSimulation("u", { ...base, teaching: { plan: plan() } });
    expect(vi.mocked(generateText)).toHaveBeenCalledTimes(2);
    const retry = vi.mocked(generateText).mock.calls[1][0] as { prompt: string; system: string };
    expect(retry.prompt).toContain('只重评以下项目。ID及绝对上限 [["c1",10]]');
    expect(retry.system).not.toContain("c2 建议");
    expect(out.totalScore).toBe(10);
    expect(out.feedback).toBe("部分证据需要教师核对。");
    expect(out.reviewReasons).toEqual(["需求分析需老师核对（评分时拿不准或证据不全）"]);
    seenByStudent(out);
  });

  it("重问后合格就采纳，不需要复核", async () => {
    vi.mocked(generateText)
      .mockResolvedValueOnce(answer([{ ...c1, sources: ["T3"] }, c2]))
      .mockResolvedValueOnce(answer([c1]));
    const out = await evaluateSimulation("u", { ...base, teaching: { plan: plan() } });
    expect(out.totalScore).toBe(18);
    expect(out.reviewReasons).toEqual([]);
  });

  it("对话过长：不调用模型，直接交老师", async () => {
    const out = await evaluateSimulation("u", { ...base, transcript: [{ role: "student", text: "很长".repeat(30000) }], teaching: { plan: plan() } });
    expect(vi.mocked(generateText)).not.toHaveBeenCalled();
    expect(out.totalScore).toBe(0);
    expect(out.reviewReasons).toContain("对话超过完整评阅范围，需老师通读原始记录");
    seenByStudent(out);
  });

  it("没打开：走原来的评分，温度和提示词版本不变", async () => {
    vi.mocked(generateText).mockResolvedValue({
      text: JSON.stringify({
        totalScore: 28,
        feedback: "好",
        rubricBreakdown: [
          { criterionId: "c1", score: 8, maxScore: 10, comment: "好", evidence: [{ studentText: "请问你每月奶茶花多少？", comment: "问了" }] },
          { criterionId: "c2", score: 20, maxScore: 25, comment: "好", evidence: [{ studentText: "建议把奶茶降到300元", comment: "建议" }] },
        ],
      }),
      usage: {},
    } as never);
    const out = await evaluateSimulation("u", base);
    expect((vi.mocked(generateText).mock.calls[0][0] as { temperature: number }).temperature).toBe(0.3);
    expect(vi.mocked(prisma.aiRun.create).mock.calls[0][0].data.promptVersion).not.toMatch(/checklist|evidence-v3/);
    expect(out).toMatchObject({ totalScore: 28, reviewReasons: [] });
  });
});

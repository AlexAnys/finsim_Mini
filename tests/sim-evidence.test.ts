import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    aiRun: { create: vi.fn(), update: vi.fn() },
    aiToolSetting: { findUnique: vi.fn() },
  },
}));

vi.mock("ai", () => ({
  generateText: vi.fn(),
  streamText: vi.fn(),
}));

vi.mock("@ai-sdk/openai-compatible", () => ({
  createOpenAICompatible: vi.fn(() => ({ chat: vi.fn(() => ({})) })),
}));

import { generateText } from "ai";
import { classifyEvidence, countMismatchedEvidence, normalizeEvidenceText } from "@/lib/services/ai.service";

const mk = (fn: unknown) => fn as ReturnType<typeof vi.fn>;
// 新教学模式的评分结果没有这一项，所以从联合类型里取出来
const evidenceCheckOf = (result: unknown) =>
  (result as { evidenceCheck: { retried: boolean; retryFailed: boolean; firstPass: Record<string, number>; final: Record<string, number> } }).evidenceCheck;

beforeEach(() => {
  vi.resetAllMocks();
  process.env.AI_PROVIDER = "qwen";
  process.env.QWEN_API_KEY = "test";
  process.env.QWEN_BASE_URL = "https://example.test";
  process.env.QWEN_MODEL = "qwen-plus";
});

describe("countMismatchedEvidence", () => {
  it("returns 0 when all studentText found in transcript", () => {
    const n = countMismatchedEvidence(
      [
        {
          evidence: [
            { studentText: "您好，请问您的风险偏好如何" },
            { studentText: "我建议您配置 50% 股票" },
          ],
        },
      ],
      "您好，请问您的风险偏好如何\n我建议您配置 50% 股票",
    );
    expect(n).toBe(0);
  });

  it("counts each fabricated quote", () => {
    const n = countMismatchedEvidence(
      [
        {
          evidence: [
            { studentText: "实际在对话中说的话" },
            { studentText: "AI 凭空编造的话" },
            { studentText: "另一句编造的话" },
          ],
        },
      ],
      "实际在对话中说的话\n其他内容",
    );
    expect(n).toBe(2);
  });

  it("does not count empty studentText (AI declared no quote)", () => {
    const n = countMismatchedEvidence(
      [{ evidence: [{ studentText: "" }, { studentText: "找得到的" }] }],
      "找得到的",
    );
    expect(n).toBe(0);
  });

  it("handles missing evidence field gracefully", () => {
    const n = countMismatchedEvidence([{}], "anything");
    expect(n).toBe(0);
  });

  it("counts across multiple rubric items", () => {
    const n = countMismatchedEvidence(
      [
        { evidence: [{ studentText: "ok" }, { studentText: "missing1" }] },
        { evidence: [{ studentText: "also missing" }] },
      ],
      "ok",
    );
    expect(n).toBe(2);
  });

  it("treats a quote that differs only by punctuation or spaces as found (owner decision 12-18)", () => {
    const n = countMismatchedEvidence(
      [
        {
          evidence: [
            { studentText: "您好请问您的风险偏好如何" },
            { studentText: "我建议您配置50%股票。" },
            { studentText: "收益, 和风险是相关的!" },
          ],
        },
      ],
      ["您好，请问您的风险偏好如何？", "我建议您配置 50% 股票", "收益，和风险是相关的！"],
    );
    expect(n).toBe(0);
  });

  it("keeps punctuation that changes a number: 1.5% is not 15%, -5% is not 5% (Codex review)", () => {
    expect(countMismatchedEvidence([{ evidence: [{ studentText: "预期收益为15%" }] }], ["预期收益为1.5%"])).toBe(1);
    expect(countMismatchedEvidence([{ evidence: [{ studentText: "收益率为5%" }] }], ["收益率为-5%"])).toBe(1);
    expect(countMismatchedEvidence([{ evidence: [{ studentText: "比例是13" }] }], ["比例是1/3"])).toBe(1);
    // 数字两边的句末标点、全角数字照样不算差别
    expect(countMismatchedEvidence([{ evidence: [{ studentText: "预期收益为１．５％。" }] }], ["预期收益为 1.5%"])).toBe(0);
    expect(countMismatchedEvidence([{ evidence: [{ studentText: "亏损-5%，可以接受" }] }], ["亏损 -5% 可以接受！"])).toBe(0);
  });

  it("still counts a quote whose words differ, even by one character", () => {
    const n = countMismatchedEvidence(
      [{ evidence: [{ studentText: "我建议您配置60%股票" }] }],
      ["我建议您配置 50% 股票"],
    );
    expect(n).toBe(1);
  });

  it("does not let a quote made only of punctuation pass through the loose match", () => {
    expect(countMismatchedEvidence([{ evidence: [{ studentText: "……" }] }], ["好的。"])).toBe(1);
  });
});

describe("normalizeEvidenceText / classifyEvidence", () => {
  it("drops spaces, punctuation, mood tags and full-width differences, keeps words, digits and %", () => {
    expect(normalizeEvidenceText("［MOOD:calm］您好，ＡＢＣ 50％！")).toBe("您好ABC50%");
    expect(normalizeEvidenceText("[MOOD:happy] 风险 偏好？")).toBe("风险偏好");
    expect(normalizeEvidenceText("收益 1.5%，亏损 -5%，比例 1/3。")).toBe("收益1.5%亏损-5%比例1/3");
  });

  it("sorts every quote into exact / punctuation-only / customer words / joined lines / not found", () => {
    const counts = classifyEvidence(
      [
        { evidence: [{ studentText: "收益与风险相关" }, { studentText: "收益与风险相关。" }, { studentText: "" }] },
        { evidence: [{ studentText: "我最多亏一成" }, { studentText: "收益与风险相关您怎么看" }, { studentText: "学生没说过" }] },
      ],
      ["收益与风险相关", "您怎么看？"],
      ["我最多亏一成。"],
    );
    expect(counts).toEqual({ checked: 5, exact: 1, loose: 1, client: 1, joined: 1, missing: 1 });
  });
});

describe("evaluateSimulation evidence wiring", () => {
  const input = { taskName: "理财", scenario: "咨询", strictnessLevel: "MODERATE", transcript: [{ role: "student", text: "收益与风险相关" }], rubric: [{ id: "C1", name: "风险", maxPoints: 10 }] };
  const response = (evidence: unknown) => ({ text: JSON.stringify({ totalScore: 5, feedback: "反馈", rubricBreakdown: [{ criterionId: "C1", score: 5, maxScore: 10, comment: "评语", ...(evidence === undefined ? {} : { evidence }) }] }), usage: { inputTokens: 100, outputTokens: 30 } });
  it("preserves verified student evidence", async () => {
    mk(generateText).mockResolvedValue(response([{ studentText: "收益与风险相关", comment: "正确识别风险" }]));
    const { evaluateSimulation } = await import("@/lib/services/ai.service");
    const result = await evaluateSimulation("u", input);
    expect(result.rubricBreakdown[0].evidence[0]).toMatchObject({ studentText: "收益与风险相关", unverified: false });
  });
  it("把 AI 给的概念标签交回去，全班薄弱点汇总靠它", async () => {
    const graded = JSON.parse(response([{ studentText: "收益与风险相关", comment: "依据" }]).text);
    mk(generateText).mockResolvedValue({ text: JSON.stringify({ ...graded, conceptTags: ["复利", "风险"] }), usage: {} });
    const { evaluateSimulation } = await import("@/lib/services/ai.service");
    expect((await evaluateSimulation("u", input)).conceptTags).toEqual(["复利", "风险"]);
  });
  it("keeps the score but holds it for teacher review when quotes still don't match after one retry (owner decision 12-18)", async () => {
    mk(generateText).mockResolvedValue(response([{ studentText: "学生没说过", comment: "编造" }]));
    const { evaluateSimulation } = await import("@/lib/services/ai.service");
    const result = await evaluateSimulation("u", input);
    expect(generateText).toHaveBeenCalledTimes(2);
    expect(result.totalScore).toBe(5);
    expect(result.reviewReasons).toEqual(["有 1 条引用的学生原话在对话里找不到"]);
    expect(result.rubricBreakdown[0].evidence[0]).toMatchObject({ studentText: "学生没说过", unverified: true });
    expect(evidenceCheckOf(result)).toMatchObject({ retried: true, retryFailed: false,
      firstPass: { checked: 1, missing: 1 }, final: { checked: 1, missing: 1 } });
  });
  it("accepts a quote that differs only by punctuation without asking again", async () => {
    mk(generateText).mockResolvedValue(response([{ studentText: "收益，与风险相关。", comment: "标点不同" }]));
    const { evaluateSimulation } = await import("@/lib/services/ai.service");
    const result = await evaluateSimulation("u", input);
    expect(generateText).toHaveBeenCalledTimes(1);
    expect(result.reviewReasons).toEqual([]);
    expect(result.rubricBreakdown[0].evidence[0].unverified).toBe(false);
    expect(evidenceCheckOf(result)).toMatchObject({ retried: false, final: { checked: 1, loose: 1 } });
  });
  it("keeps the first score for teacher review when the evidence retry itself fails", async () => {
    mk(generateText).mockResolvedValueOnce(response([{ studentText: "学生没说过", comment: "编造" }]))
      .mockRejectedValueOnce(new Error("fetch failed"));
    const { evaluateSimulation } = await import("@/lib/services/ai.service");
    const result = await evaluateSimulation("u", input);
    expect(result.totalScore).toBe(5);
    expect(result.reviewReasons).toEqual(["有 1 条引用的学生原话在对话里找不到"]);
    expect(evidenceCheckOf(result)).toMatchObject({ retried: true, retryFailed: true, final: { missing: 1 } });
  });
  it("recovers when the evidence retry replaces a fabricated quote with the actual student sentence", async () => {
    mk(generateText).mockResolvedValueOnce(response([{ studentText: "编造的话", comment: "错误引用" }]))
      .mockResolvedValueOnce(response([{ studentText: "收益与风险相关", comment: "学生原话" }]));
    const { evaluateSimulation } = await import("@/lib/services/ai.service");
    const result = await evaluateSimulation("u", input);
    expect(result.totalScore).toBe(5);
    expect(result.rubricBreakdown[0].evidence[0].studentText).toBe("收益与风险相关");
    expect(generateText).toHaveBeenCalledTimes(2);
    expect(mk(generateText).mock.calls[1][0].prompt).toContain("上一轮你引用的 1 条");
  });
  it("never counts a customer quote as the student's words: held for review and recorded as customer words", async () => {
    mk(generateText).mockResolvedValue(response([{ studentText: "客户说的话", comment: "不属于学生" }]));
    const { evaluateSimulation } = await import("@/lib/services/ai.service");
    const result = await evaluateSimulation("u", { ...input, transcript: [...input.transcript, { role: "ai", text: "客户说的话" }] });
    expect(result.reviewReasons).toHaveLength(1);
    expect(result.rubricBreakdown[0].evidence[0].unverified).toBe(true);
    expect(evidenceCheckOf(result).final).toMatchObject({ client: 1, missing: 0 });
  });
  it("does not repair truncated grading JSON into a partial success", async () => {
    const full = response([{ studentText: "收益与风险相关", comment: "原话" }]);
    mk(generateText).mockResolvedValue({ ...full, text: full.text.slice(0, -1) });
    const { evaluateSimulation } = await import("@/lib/services/ai.service");
    await expect(evaluateSimulation("u", input)).rejects.toThrow();
    expect(generateText).toHaveBeenCalledTimes(3);
  });
  it.each([undefined, [], Array.from({length:4}, () => ({studentText:"收益与风险相关",comment:"依据"}))])("rejects missing or oversized evidence arrays: %s", async (evidence) => {
    mk(generateText).mockResolvedValue(response(evidence));
    const { evaluateSimulation } = await import("@/lib/services/ai.service");
    await expect(evaluateSimulation("u", input)).rejects.toThrow();
  });
});

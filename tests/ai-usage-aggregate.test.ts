import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db/prisma", () => ({
  prisma: { aiRun: { groupBy: vi.fn(), findMany: vi.fn(), count: vi.fn() } },
}));

import { prisma } from "@/lib/db/prisma";
import { aggregateAiUsageByFeature, listAiRuns } from "@/lib/services/ai-usage.service";

const groupBy = prisma.aiRun.groupBy as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => vi.clearAllMocks());

describe("aggregateAiUsageByFeature", () => {
  it("由数据库按功能分组求和，不先读出全部记录（不会在 1 万条处截断）", async () => {
    groupBy.mockResolvedValue([
      { feature: "simulation", _count: { _all: 25_000, costEstUSD: 24_990 }, _sum: { inputTokens: 900_000, outputTokens: 300_000, costEstUSD: "1.25" } },
      { feature: "evaluation", _count: { _all: 3, costEstUSD: 3 }, _sum: { inputTokens: 600, outputTokens: 90, costEstUSD: "2.5" } },
    ]);

    const result = await aggregateAiUsageByFeature({ userId: "t1", feature: "simulation" });

    expect(prisma.aiRun.findMany).not.toHaveBeenCalled();
    const args = groupBy.mock.calls[0][0];
    expect(args.by).toEqual(["feature"]);
    expect(args.where).toEqual({ status: "succeeded", userId: "t1", feature: "simulation" });
    expect(args).not.toHaveProperty("take");
    expect(result).toEqual([
      { feature: "evaluation", count: 3, totalInputTokens: 600, totalOutputTokens: 90, totalCostUSD: 2.5, runsWithoutCost: 0 },
      { feature: "simulation", count: 25_000, totalInputTokens: 900_000, totalOutputTokens: 300_000, totalCostUSD: 1.25, runsWithoutCost: 10 },
    ]);
  });

  it("没有花费和用量时记 0，并数出没有花费的次数", async () => {
    groupBy.mockResolvedValue([
      { feature: "quizGrade", _count: { _all: 4, costEstUSD: 0 }, _sum: { inputTokens: null, outputTokens: null, costEstUSD: null } },
    ]);
    const result = await aggregateAiUsageByFeature({});
    expect(result).toEqual([
      { feature: "quizGrade", count: 4, totalInputTokens: 0, totalOutputTokens: 0, totalCostUSD: 0, runsWithoutCost: 4 },
    ]);
  });
});

describe("listAiRuns", () => {
  it.each([{}, { userId: "teacher" }])("管理员与教师只能读到完整匹配的元数据摘要 %o", async (scope) => {
    const valid = "提示词 simulation-dialogue-v4 · 输入 332 字";
    const rows = [valid, null, "旧提示词", valid + "多余文字", "提示词 样本 · 输入 3 字"].map((summary) => ({ summary, error: "故障诊断" }));
    vi.mocked(prisma.aiRun.findMany).mockResolvedValue(rows as never);
    vi.mocked(prisma.aiRun.count).mockResolvedValue(rows.length);
    const { items } = await listAiRuns(scope);
    expect(items.map((item) => item.summary)).toEqual([valid, null, null, null, null]);
    expect(items[0].error).toBe("故障诊断");
    expect(rows[2].summary).toBe("旧提示词");
  });
});

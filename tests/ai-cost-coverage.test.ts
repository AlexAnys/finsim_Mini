import { describe, it, expect } from "vitest";
import policy from "@/lib/ai/text-model-policy.json";
import { estimateCostUSD } from "@/lib/services/ai.service";

// 体检发现：现在所有功能都用 deepseek-v4-*，价目表里没有，花费全部记为空。
// 这条测试保证模型配置里出现的每个模型都有价格，换模型时忘了补价格会直接失败。
describe("AI 花费：模型配置里的每个模型都能估算花费", () => {
  const models = new Set<string>([policy.fallbackModel, ...Object.values(policy.tools)]);

  for (const model of models) {
    it(`${model} 有价格`, () => {
      const cost = estimateCostUSD(model, 1000, 1000);
      expect(cost).not.toBeNull();
      expect(cost).toBeGreaterThan(0);
    });
  }

  it("按 DeepSeek 官方价目（高峰、未命中缓存，作为上限）计算", () => {
    // deepseek-v4-pro：输入 $1.32/百万，输出 $3.96/百万
    expect(estimateCostUSD("deepseek-v4-pro", 1_000_000, 1_000_000)).toBeCloseTo(5.28, 6);
    // deepseek-flash 与已退役但仍可用的 deepseek-v4-flash 同价：输入 $0.3/百万，输出 $1.2/百万
    expect(estimateCostUSD("deepseek-flash", 1_000_000, 1_000_000)).toBeCloseTo(1.5, 6);
    expect(estimateCostUSD("deepseek-v4-flash", 1_000_000, 1_000_000)).toBeCloseTo(1.5, 6);
  });

  it("未知模型仍记为未知，不当成免费", () => {
    expect(estimateCostUSD("some-unknown-model", 1000, 1000)).toBeNull();
  });
});

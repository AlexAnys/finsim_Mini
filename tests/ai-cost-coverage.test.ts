import { describe, it, expect } from "vitest";
import { TEXT_MODEL } from "@/lib/ai/text-model";
import { estimateCostUSD } from "@/lib/services/ai.service";

// 换模型时忘了补价格，花费会全部记为空，这里直接失败。
describe("AI 花费", () => {
  it("现在用的模型有价格", () => {
    expect(estimateCostUSD(TEXT_MODEL, 1000, 1000)).toBeGreaterThan(0);
  });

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

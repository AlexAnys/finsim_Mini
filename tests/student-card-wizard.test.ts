import { describe, expect, it } from "vitest";
import { MAX_CARD_ITEMS } from "@/lib/student-card/spending";
import {
  emptyStudentCardForm,
  restoreStudentCardForm,
  toSpendingCardConfig,
  type StudentCardForm,
} from "@/components/student-card/student-card-wizard-section";

const filled: StudentCardForm = {
  enabled: true,
  clientName: "小林",
  monthlyIncome: "9,000",
  monthlyExpense: "7400",
  targetSurplus: "2500",
  items: [
    { category: "服饰鞋包", original: "1100" },
    { category: "饮品与非必要夜宵", original: "600" },
  ],
};

describe("出题向导 · 卡片设置转成任务配置", () => {
  it("没勾选：不带卡片", () => {
    expect(toSpendingCardConfig({ ...filled, enabled: false })).toEqual({ config: null });
  });

  it("填齐：金额去掉千分位，类别和原金额带上", () => {
    const { config, error } = toSpendingCardConfig(filled);
    expect(error).toBeUndefined();
    expect(config).toMatchObject({
      template: "spending_optimization",
      clientName: "小林",
      monthlyIncome: 9000,
      monthlyExpense: 7400,
      targetSurplus: 2500,
      items: [{ category: "服饰鞋包", original: 1100 }, { category: "饮品与非必要夜宵", original: 600 }],
    });
  });

  it("不预填任何项：设置里没有预填项，学生自己选", () => {
    const { config } = toSpendingCardConfig({ ...filled, items: [] });
    expect(config?.items).toEqual([]);
  });

  it("两格都空的预填行丢掉，只填了一格的保留", () => {
    const { config } = toSpendingCardConfig({
      ...filled,
      items: [{ category: "", original: "" }, { category: "打车", original: "" }, { category: " ", original: "300" }],
    });
    expect(config?.items).toEqual([{ category: "打车" }, { original: 300 }]);
  });

  it("项数范围可选，保留在草稿与冻结配置，和预填分开校验", () => {
    const form = { ...filled, minItems: "2", maxItems: "3" };
    expect(restoreStudentCardForm(form)).toEqual(form);
    expect(toSpendingCardConfig(form).config).toMatchObject({ minItems: 2, maxItems: 3 });
    expect(toSpendingCardConfig({ ...form, minItems: "4" }).error).toContain("最少");
    expect(toSpendingCardConfig({ ...filled, maxItems: "1" }).error).toContain("预填");
    expect(toSpendingCardConfig({ ...form, maxItems: "9" }).config).toBeNull();
    expect(toSpendingCardConfig(filled).config).not.toHaveProperty("minItems");
  });

  it("没填月收入：给老师看得懂的提示", () => {
    expect(toSpendingCardConfig({ ...filled, monthlyIncome: "" }).error).toBe("请填写客户的月收入");
  });
});

describe("出题向导 · 存草稿后恢复卡片设置", () => {
  it("存进草稿的 JSON 原样恢复", () => {
    expect(restoreStudentCardForm(JSON.parse(JSON.stringify(filled)))).toEqual(filled);
  });

  it("草稿里没有卡片或形状不对：不恢复", () => {
    expect(restoreStudentCardForm(undefined)).toBeNull();
    expect(restoreStudentCardForm("x")).toBeNull();
    expect(restoreStudentCardForm([1])).toBeNull();
  });

  it("缺字段补空，预填项最多 MAX_CARD_ITEMS 项，没有就是空列表", () => {
    const r = restoreStudentCardForm({ enabled: true, monthlyIncome: 9000, items: Array(MAX_CARD_ITEMS + 2).fill({ category: "a" }) });
    expect(r?.monthlyIncome).toBe("");
    expect(r?.items).toHaveLength(MAX_CARD_ITEMS);
    expect(r?.items[0]).toEqual({ category: "a", original: "" });
    expect(restoreStudentCardForm({ enabled: true })?.items).toEqual([]);
    expect(emptyStudentCardForm().items).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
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

  it("缺字段补空，笔数最多 5 笔，没有笔数时给两笔空的", () => {
    const r = restoreStudentCardForm({ enabled: true, monthlyIncome: 9000, items: Array(7).fill({ category: "a" }) });
    expect(r?.monthlyIncome).toBe("");
    expect(r?.items).toHaveLength(5);
    expect(r?.items[0]).toEqual({ category: "a", original: "" });
    expect(restoreStudentCardForm({ enabled: true })?.items).toEqual(emptyStudentCardForm().items);
  });
});

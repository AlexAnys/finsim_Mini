import { describe, expect, it } from "vitest";
import { cardProblemSummary } from "@/components/student-card/spending-card-review";
import {
  checkQuote,
  checkSpendingCard,
  emptySpendingAnswer,
  expectedSpending,
  markNumber,
  parseAmount,
  parseSpendingCardConfig,
  renderCardForClient,
  spendingCardAnswerSchema,
  type SpendingCardAnswer,
  type SpendingCardConfig,
} from "@/lib/student-card/spending";

// 老师截图里的小林：月收入 9,000，原月支出 7,400，目标月结余 2,500
const config: SpendingCardConfig = {
  template: "spending_optimization",
  version: 1,
  clientName: "小林",
  monthlyIncome: 9000,
  monthlyExpense: 7400,
  targetSurplus: 2500,
  items: [
    { category: "服饰鞋包", original: 1100 },
    { category: "饮品与非必要夜宵", original: 600 },
  ],
};

const transcript = [
  { id: "m1", role: "ai", text: "你好，我是小林，想两年内攒够买车首付。" },
  { id: "m2", role: "student", text: "能说说钱主要花在哪儿吗？" },
  { id: "m3", role: "ai", text: "我挺爱买衣服鞋子的，上个月光衣服包包就花了 1,100 左右。" },
  { id: "m4", role: "student", text: "奶茶夜宵呢？" },
  { id: "m5", role: "ai", text: "奶茶夜宵每周留两次就好，全戒掉我做不到。" },
];

function answer(over: Partial<SpendingCardAnswer> = {}): SpendingCardAnswer {
  const base = emptySpendingAnswer(config);
  base.items[0] = { ...base.items[0], adjusted: "500", saved: "600", quote: "上个月光衣服包包就花了 1,100 左右", quoteMessageId: "m3", motive: "见客户想体面", method: "先配齐基本款" };
  base.items[1] = { ...base.items[1], adjusted: "300", saved: "300", quote: "奶茶夜宵每周留两次就好", motive: "加班后犒劳自己", method: "每周两次" };
  // 每月节省 900；月结余 1600+900=2500；结余率 27.78%；目标缺口 0
  base.summary = { saved: "900", surplus: "2,500", rate: "27.78", gap: "0" };
  return { ...base, ...over };
}

describe("消费优化卡 · 设置校验", () => {
  it("合法设置通过，缺月收入或模板不对不通过", () => {
    expect(parseSpendingCardConfig(config)).not.toBeNull();
    expect(parseSpendingCardConfig({ ...config, monthlyIncome: 0 })).toBeNull();
    expect(parseSpendingCardConfig({ ...config, template: "other" })).toBeNull();
    expect(parseSpendingCardConfig({ ...config, items: [] })).toBeNull();
    expect(parseSpendingCardConfig(null)).toBeNull();
  });

  it("空白答案按老师预填带出类别和原金额", () => {
    const a = emptySpendingAnswer(config);
    expect(a.items.map((i) => [i.category, i.original])).toEqual([["服饰鞋包", "1100"], ["饮品与非必要夜宵", "600"]]);
    expect(a.status).toBe("draft");
  });

  it("学生答案超长字段被拒", () => {
    const bad = answer();
    bad.items[0].motive = "很".repeat(1001);
    expect(spendingCardAnswerSchema.safeParse(bad).success).toBe(false);
  });
});

describe("消费优化卡 · 计算核对", () => {
  it("parseAmount 认千分位、元、%，看不懂返回 NaN", () => {
    expect(parseAmount("2,500")).toBe(2500);
    expect(parseAmount("2，500 元")).toBe(2500);
    expect(parseAmount("27.78%")).toBe(27.78);
    expect(parseAmount("")).toBeNaN();
    expect(parseAmount("约两千")).toBeNaN();
    expect(parseAmount("1.2.3")).toBeNaN();
  });

  it("参考答案全部标对", () => {
    const c = checkSpendingCard(config, answer(), transcript);
    expect(c.items.map((i) => i.saved.status)).toEqual(["ok", "ok"]);
    expect(Object.values(c.summary).map((m) => m.status)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(c.wrongCount).toBe(0);
    expect(c.quoteMissingCount).toBe(0);
  });

  it("按学生写的小数位四舍五入：27.8 / 28 都算对，27.7 不对", () => {
    const exp = expectedSpending(config, answer()).rate; // 27.777…
    expect(markNumber("27.8", exp).status).toBe("ok");
    expect(markNumber("28%", exp).status).toBe("ok");
    expect(markNumber("27.7", exp).status).toBe("wrong");
    expect(markNumber("0.2778", exp).status).toBe("wrong");
  });

  it("算错的格子被标出并给出应为多少", () => {
    const a = answer({ summary: { saved: "800", surplus: "2400", rate: "26.67", gap: "100" } });
    const c = checkSpendingCard(config, a, transcript);
    expect(c.summary.saved).toEqual({ status: "wrong", expected: 900 });
    expect(c.summary.surplus).toEqual({ status: "wrong", expected: 2500 });
    expect(c.summary.gap).toEqual({ status: "wrong", expected: 0 });
    expect(c.wrongCount).toBe(4);
  });

  it("单笔省多少算错只标这一笔", () => {
    const a = answer();
    a.items[1] = { ...a.items[1], saved: "350" };
    const c = checkSpendingCard(config, a, transcript);
    expect(c.items[1].saved).toEqual({ status: "wrong", expected: 300 });
    expect(c.items[0].saved.status).toBe("ok");
  });

  it("漏填调整后金额：这一笔和汇总无法核对，空着的格子标没填", () => {
    const a = answer();
    a.items[0] = { ...a.items[0], adjusted: "", saved: "" };
    const c = checkSpendingCard(config, a, transcript);
    expect(c.items[0].saved.status).toBe("empty");
    expect(c.summary.saved.status).toBe("na");
    expect(c.summary.surplus.status).toBe("na");
    expect(c.wrongCount).toBe(0);
  });

  it("调整后比原来还多（负的节省）照实核对", () => {
    const a = answer();
    a.items[1] = { ...a.items[1], adjusted: "700", saved: "-100" };
    a.summary = { saved: "500", surplus: "2100", rate: "23.33", gap: "400" };
    const c = checkSpendingCard(config, a, transcript);
    expect(c.items[1].saved.status).toBe("ok");
    expect(Object.values(c.summary).every((m) => m.status === "ok")).toBe(true);
  });

  it("学生改了原金额时按学生填的算", () => {
    const a = answer();
    a.items[0] = { ...a.items[0], original: "1,200", adjusted: "600", saved: "600" };
    expect(checkSpendingCard(config, a, transcript).items[0].saved.status).toBe("ok");
  });

  it("老师没预填原金额、学生也没填时无法核对", () => {
    const cfg = { ...config, items: [{}, {}] };
    const a = emptySpendingAnswer(cfg);
    a.items[0] = { ...a.items[0], adjusted: "500", saved: "600" };
    expect(checkSpendingCard(cfg, a, transcript).items[0].saved.status).toBe("na");
  });
});

describe("消费优化卡 · 原话核对", () => {
  it("点选引用：标 linked 和第几句", () => {
    expect(checkQuote({ quote: "上个月光衣服包包就花了 1,100 左右", quoteMessageId: "m3" }, transcript)).toEqual({ status: "linked", messageIndex: 3 });
  });

  it("手打的引用能在客户的话里找到：found，忽略标点和空格", () => {
    expect(checkQuote({ quote: "“奶茶夜宵每周留两次就好”" }, transcript)).toEqual({ status: "found", messageIndex: 5 });
    // 少了千分位逗号和空格也算同一句
    expect(checkQuote({ quote: "上个月光衣服包包就花了1100左右" }, transcript).status).toBe("found");
  });

  it("改过字或编的引用：not_found", () => {
    expect(checkQuote({ quote: "奶茶夜宵我可以全戒掉" }, transcript).status).toBe("not_found");
  });

  it("引用的是学生自己说的话不算客户原话", () => {
    expect(checkQuote({ quote: "能说说钱主要花在哪儿吗" }, transcript).status).toBe("not_found");
  });

  it("点选的消息 id 被篡改成学生消息时按全文找，找不到就 not_found", () => {
    expect(checkQuote({ quote: "能说说钱主要花在哪儿吗", quoteMessageId: "m2" }, transcript).status).toBe("not_found");
  });

  it("没填：empty", () => {
    expect(checkQuote({ quote: "  " }, transcript).status).toBe("empty");
  });
});

describe("消费优化卡 · 发给客户的文字", () => {
  it("包含基础数字、两笔调整和汇总，只用学生填的内容", () => {
    const text = renderCardForClient(config, answer());
    expect(text).toContain("月收入 9,000 元；原月支出 7,400 元；原月结余 1,600 元；目标月结余 2,500 元");
    expect(text).toContain("01 服饰鞋包：每月 1100 元 → 500 元（省 600 元）");
    expect(text).toContain("调整做法：每周两次");
    expect(text).toContain("每月节省 900 元；月结余 2,500 元；结余率 27.78；目标缺口 0 元");
  });

  it("没填的格子写（没填）", () => {
    const text = renderCardForClient(config, emptySpendingAnswer(config));
    expect(text).toContain("→ （没填） 元");
  });
});

describe("消费优化卡 · 批改页的一句话问题摘要", () => {
  it("全填且都对：计算和原话都已核对", () => {
    const check = checkSpendingCard(config, answer(), transcript);
    expect(check.wrongCount).toBe(0);
    expect(cardProblemSummary(check)).toBe("计算和原话都已核对");
  });

  it("空卡不能说成都已核对：数出没填的格子", () => {
    const check = checkSpendingCard(config, emptySpendingAnswer(config), transcript);
    // 2 笔各 1 个「省多少」+ 1 句原话，汇总 4 格
    expect(cardProblemSummary(check)).toBe("8 处没填");
  });
});

import { describe, expect, it } from "vitest";
import { createDeidSession, refCode, stripRefCodes, truncateDeidentified } from "@/lib/ai/deidentify";

describe("学情分析的临时代号", () => {
  it("截在代号任意位置都整段去掉，保留完整代号和普通文字", () => {
    const prefix = "请学生S001和";
    const alias = "学生S123";
    const text = prefix + alias + "发言";
    for (let i = 0; i < alias.length; i++) {
      expect(truncateDeidentified(text, prefix.length + i)).toBe(prefix);
    }
    expect(truncateDeidentified(text, prefix.length + alias.length)).toBe(prefix + alias);
    expect(truncateDeidentified("请学生回答", 3)).toBe("请学生");
  });

  it("AI 连着写几个人、把代号写进括号或接着写同学，都换得回姓名；别的 S 加数字不动", () => {
    const session = createDeidSession(["合成甲", "合成乙", "合成丙"].map((name, i) => ({ id: String(i), name })));
    expect(session.restore("学生S01、S02、S03")).toBe("合成甲、合成乙、合成丙");
    expect(session.restore("S01同学和学生（S02）")).toBe("合成甲同学和学生（合成乙）");
    expect(session.restore("学生S01、S02、S03", new Set(["0", "2"]))).toBe("合成甲、某学生、合成丙");
    // 名单里省写的也要对得上人，和正文认法一样
    expect(["学生S02", "S02", "学生 s2", " 学生S02 "].map(session.resolve)).toEqual(["1", "1", "1", "1"]);
    expect(["合成乙", "S04", "S021", "学生S02、S03", ""].map(session.resolve)).toEqual([null, null, null, null, null]);
    for (const text of ["标普S500", "S1类", "PS02", "S04"]) expect(session.restore(text)).toBe(text);
    expect(truncateDeidentified("关注学生S01、S02的预算", "关注学生S01、S0".length)).toBe("关注学生S01、");
  });

  it("学生自己起的名字里有花括号，照样换得出去、换得回来", () => {
    const session = createDeidSession([{ id: "a", name: "{2}小林" }, { id: "b", name: "小{1,3}" }]);
    const raw = "{2}小林和小{1,3}要练习";
    expect(session.sanitize(raw)).toBe("学生S01和学生S02要练习");
    expect(session.restore("学生S01和学生S02要练习")).toBe(raw);
  });

  it("姓名紧接次数、分数或年份时分隔数字，不把超长代号认成另一人", () => {
    const session = createDeidSession(Array.from({ length: 20 }, (_, i) => ({
      id: String(i), name: i === 0 ? "合成甲" : `样本${i + 1}号`,
    })));
    for (const suffix of ["3次", "85分", "2024年"]) {
      const masked = session.sanitize("合成甲" + suffix);
      expect(masked).toBe("学生S01 " + suffix);
      expect(session.restore(masked)).toBe("合成甲 " + suffix);
    }
    expect(session.restore("学生S013次，学生S0185分，学生S012024年")).toBe("学生S013次，学生S0185分，学生S012024年");
    expect(session.restore("学生s002和学生S13")).toBe("样本2号和样本13号");
  });

  it("按 ID 去重，同名优先认本人，其余不猜", () => {
    const session = createDeidSession([
      { id: "a", name: " 张伟 " }, { id: "a", name: "张伟" },
      { id: "b", name: "张伟" }, { id: "c", name: "张伟明" },
    ]);
    expect(session.sanitize("张伟明和张伟", "b")).toBe("学生S03和学生S02");
    expect(session.sanitize("张伟", "c")).toBe("某学生");
    expect(session.sanitize("张伟")).toBe("某学生");
    expect(session.resolve("学生S02")).toBe("b");
    expect(session.resolve("学生S04")).toBeNull();
    expect(session.restore("学生 S1与学生s002，低分学生12人，学生S04")).toBe("张伟与张伟，低分学生12人，学生S04");
    expect(() => session.aliasOf("unknown")).toThrow();
  });

  it("旧缓存和当前名册里同一人改过名，两个名字都要遮盖，只分配一个代号", () => {
    const session = createDeidSession([{ id: "a", name: "新样本名" }, { id: "a", name: "旧样本名" }]);
    expect(session.sanitize("新样本名和旧样本名")).toBe("学生S01和学生S01");
    expect(session.restore("学生S01")).toBe("新样本名");
    expect(session.resolve("学生S02")).toBeNull();
  });

  it("只用来遮盖旧缓存的学生不因模型猜中代号而显名", () => {
    const session = createDeidSession([{ id: "a", name: "样本甲" }, { id: "b", name: "样本乙" }]);
    expect(session.restore("学生S01和学生 S2", new Set(["a"]))).toBe("样本甲和某学生");
    expect(session.restore("学生S02")).toBe("样本乙");
  });

  it("只扫描一遍，转义特殊字符，避免英文词内误伤，跳过单字名", () => {
    const session = createDeidSession([
      { id: "a", name: "A.$&()" }, { id: "b", name: "Ann" },
      { id: "c", name: "甲" }, { id: "d", name: "学生" },
    ]);
    const raw = "A.$&()、Ann和Anna、xAnn、甲";
    const masked = session.sanitize(raw);
    expect(masked).toBe("学生S01、学生S02和Anna、xAnn、甲");
    expect(session.restore(masked)).toBe(raw);
    expect(session.sanitize("。".repeat(399) + "Ann").slice(0, 400)).not.toContain("A");
    expect(session.sanitize("记录 03dc5e66-f14f-45e4-8c84-c4f1aceba089")).not.toContain("03dc5e66");
  });

  it("超过 99 人仍等宽，未知编号不截短匹配，编号只在本次有效", () => {
    const session = createDeidSession(Array.from({ length: 101 }, (_, i) => ({ id: String(i), name: "测试" + i })));
    expect(session.aliasOf("0")).toBe("学生S001");
    expect(session.aliasOf("100")).toBe("学生S101");
    expect(session.restore("学生S101 学生S1010")).toBe("测试100 学生S1010");
    expect(createDeidSession([]).resolve("学生S001")).toBeNull();
    expect(refCode("SUB", 0, 12)).toBe("SUB01");
    expect(refCode("EV", 0, 100)).toBe("EV001");
    expect(stripRefCodes("参考SUB01和EV001，LEVEL12")).toBe("参考和，LEVEL12");
    expect(stripRefCodes("企业价值 EV 10亿元")).toBe("企业价值 EV 10亿元");
  });
});

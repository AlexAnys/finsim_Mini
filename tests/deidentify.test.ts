import { describe, expect, it } from "vitest";
import { createDeidSession, refCode, stripRefCodes } from "@/lib/ai/deidentify";

describe("学情分析的临时代号", () => {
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
  });
});

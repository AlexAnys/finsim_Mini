import { expect, it } from "vitest";
import { customerAnswer, isInquiry, visiblePrefix } from "@/lib/learning/role";
it("answers a fact question without interviewing the adviser back", () => {
  const question = "请按月均账单告诉我服饰和饮品各花多少，是否包含换季费用？";
  const answer = "服饰每月1100元，饮品600元，都是月均数，换季开销已摊入。";
  const extra = "你问的这两项，我想先弄清楚：服饰这块，你主要是为了什么买？";
  expect(isInquiry(question)).toBe(true);
  expect(customerAnswer(answer + extra)).toBe(answer);
  expect(visiblePrefix(answer + extra.slice(0, -1))).toBe(answer);
  expect(customerAnswer("我每周喝两次咖啡。这个习惯我希望保留。")).toBe("我每周喝两次咖啡。这个习惯我希望保留。");
});
it("keeps a clarification and legitimate proposal negotiation", () => {
  expect(isInquiry("调整到每月500，可以吗？")).toBe(false);
  expect(customerAnswer("你问的是哪一个月？")).toBe("你问的是哪一个月？");
  expect(customerAnswer("我有点担心。你能解释新方案为什么合适吗？")).toBe("我有点担心。你能解释新方案为什么合适吗？");
});

import { expect, it } from "vitest";
import { isSendKey } from "@/lib/utils/send-key";

const enter = { key: "Enter", shiftKey: false, nativeEvent: {} };

it("回车是发送；换行、选拼音时的回车不是（苹果浏览器只给 keyCode 229）", () => {
  expect(isSendKey(enter)).toBe(true);
  expect(isSendKey({ ...enter, shiftKey: true })).toBe(false);
  expect(isSendKey({ ...enter, nativeEvent: { isComposing: true } })).toBe(false);
  expect(isSendKey({ ...enter, keyCode: 229 })).toBe(false);
  expect(isSendKey({ ...enter, key: "a" })).toBe(false);
});

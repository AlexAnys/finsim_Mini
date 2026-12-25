import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { draftableMessages, historyBeforeSending, isResendOf, restoredMessages, unansweredMessage } from "@/lib/simulation/draft-messages";
import { MAX_GRADED_CHARS, MAX_MESSAGE_CHARS, MAX_TRANSCRIPT_MESSAGES, transcriptFull } from "@/lib/simulation/limits";
import { checkTranscript, signReply } from "@/lib/simulation/transcript-receipt";
import { isSendKey } from "@/lib/utils/send-key";
import { transcriptMessageSchema } from "@/lib/validators/submission.schema";

const secret = randomBytes(24).toString("hex");
const binding = { taskInstanceId: "instance", studentId: "student" };

describe("客户说到一半就刷新页面", () => {
  const opening = { id: "0", role: "ai", text: "您好" };
  const asked = { id: "1", role: "student", text: "您最近在存钱吗？" };
  const half = { id: "2", role: "ai", text: "其实我最" };

  it("半句回复不存进草稿，重发后照常交卷，不会被转去复核", () => {
    // 以前：半句留在对话里 → 核对不上 → 出不了分
    const withHalf = [opening, asked, half];
    expect(checkTranscript(binding, withHalf, ["您好"], secret).ok).toBe(false);

    const restored = draftableMessages(withHalf, "2");
    expect(restored).toEqual([opening, asked]);
    expect(unansweredMessage(restored)).toBe(asked);

    const text = "其实我最近每个月能存一点。";
    const finished = [...restored, { id: "3", role: "ai", text, receipt: signReply(binding, restored, text, secret) }];
    expect(checkTranscript(binding, finished, ["您好"], secret)).toEqual({ ok: true, cardReplies: [] });
  });

  it("说完的回复照常存", () => {
    expect(draftableMessages([opening, asked, half], null)).toHaveLength(3);
  });

  it("最后一句是客户说的，就没有要重发的话", () => {
    expect(unansweredMessage([opening])).toBeNull();
    expect(unansweredMessage([])).toBeNull();
  });
});

describe("打开以前存的草稿", () => {
  const opening = { id: "0", role: "ai", text: "您好" };
  const asked = { id: "1", role: "student", text: "您最近在存钱吗？" };
  const done = { id: "2", role: "ai", text: "能存一点。", receipt: "r", moodScore: 0.5 };

  it("旧版本存下的半句回复和空回复去掉，说完的留着", () => {
    expect(restoredMessages([opening, asked, { id: "2", role: "ai", text: "能存" }])).toEqual([opening, asked]);
    expect(restoredMessages([opening, asked, { id: "2", role: "ai", text: "" }])).toEqual([opening, asked]);
    expect(restoredMessages([opening, asked, done])).toEqual([opening, asked, done]);
    // 老师预览时回复没有凭证，但有情绪分，说完了的
    expect(restoredMessages([opening, asked, { ...done, receipt: undefined }])).toHaveLength(3);
  });

  it("只有开场白、或草稿坏了，都打得开", () => {
    expect(restoredMessages([opening])).toEqual([opening]);
    expect(restoredMessages(undefined)).toEqual([]);
  });

  it("原样重发、后面再加几句的，换掉那一句；改过字的、另写一句的，两句都留着", () => {
    const said = "我建议先留出六个月应急资金。";
    expect(isResendOf(said, said)).toBe(true);
    expect(isResendOf(said, `另外，${said}您看行吗？`)).toBe(true);
    // 改过字的两句都留着：差两个字就可能是另一个问题
    expect(isResendOf("您平时有投资的习惯吗？", "您平时有存钱的习惯吗？")).toBe(false);
    expect(isResendOf(said, "我建议先留出")).toBe(false);
    expect(isResendOf(said, "您平时有投资的习惯吗？")).toBe(false);
    // 开头或结尾一样、说的是两件事：两句都留着
    expect(isResendOf("我建议您可以先还清信用卡", "我建议您可以把奶茶减到每周两次")).toBe(false);
    expect(isResendOf("先还清信用卡，您觉得怎么样？", "每月固定存一千，您觉得怎么样？")).toBe(false);
  });
});

describe("对话长度", () => {
  const chat = (count: number, chars = 20) => Array.from({ length: count }, () => ({ text: "字".repeat(chars) }));

  it("能聊多长就能交多长：聊到第 26 句不再报错，到上限前提醒交卷", () => {
    expect(MAX_TRANSCRIPT_MESSAGES).toBe(120);
    expect(transcriptFull(chat(51))).toBe(false);
    expect(transcriptFull(chat(118))).toBe(false);
    expect(transcriptFull(chat(119))).toBe(true);
  });

  it("每句都很长时，按评分读得到的字数提前请学生交卷", () => {
    expect(transcriptFull(chat(80, 300))).toBe(false);
    expect(transcriptFull(chat(100, 300))).toBe(true);
    // 没提醒就发出去的话，连同客户回复都在评分读得到的范围里
    for (let n = 0; !transcriptFull(chat(n, 300), 300); n += 2) {
      const text = [...chat(n, 300), { text: "字".repeat(300) }, { text: "字".repeat(1000) }].map((m) => `理财经理: ${m.text}`).join("\n");
      expect(text.length).toBeLessThanOrEqual(MAX_GRADED_CHARS);
    }
  });

  it("快到上限时，没得到回复的那句能重发，不会算两遍；另写一句才说到上限了", () => {
    const talk = chat(27, 1000).map((m, i) => ({ ...m, id: `${i}`, role: i % 2 ? "student" : "ai" }));
    const text = "信".repeat(1000);
    expect(transcriptFull(talk, text.length)).toBe(false); // 第一次发得出去
    const failed = [...talk, { id: "waiting", role: "student", text }]; // 客户没回，那句留在对话里
    expect(historyBeforeSending(failed, "waiting", text)).toEqual(talk);
    expect(transcriptFull(historyBeforeSending(failed, "waiting", text), text.length)).toBe(false);
    const another = "另".repeat(1000);
    expect(transcriptFull(historyBeforeSending(failed, "waiting", another), another.length)).toBe(true);
    expect(historyBeforeSending(failed, null, text)).toBe(failed); // 已经得到回复的不换掉
  });

  it("输入框放得下的话，交卷也收得下", () => {
    const message = { id: "1", role: "student", text: "字".repeat(MAX_MESSAGE_CHARS), timestamp: new Date().toISOString() };
    expect(transcriptMessageSchema.safeParse(message).success).toBe(true);
  });
});

describe("回车发送", () => {
  const enter = { key: "Enter", shiftKey: false, nativeEvent: {} };

  it("拼音选字时的回车不发送", () => {
    expect(isSendKey({ ...enter, nativeEvent: { isComposing: true } })).toBe(false);
    expect(isSendKey({ ...enter, keyCode: 229 })).toBe(false);
  });

  it("平常的回车发送，Shift 加回车换行", () => {
    expect(isSendKey({ ...enter, keyCode: 13 })).toBe(true);
    expect(isSendKey({ ...enter, shiftKey: true })).toBe(false);
    expect(isSendKey({ ...enter, key: "a" })).toBe(false);
  });
});

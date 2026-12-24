import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ClosedTaskQuestions } from "@/components/student/closed-task-questions";

const text = (task: Parameters<typeof ClosedTaskQuestions>[0]["task"]) =>
  renderToStaticMarkup(createElement(ClosedTaskQuestions, { task })).replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
const quiz = (questions: Array<Record<string, unknown>>, mode = "fixed") => ({ taskType: "quiz", quizConfig: { mode }, quizQuestions: questions as never });

describe("任务关闭以后回看题目", () => {
  it("按顺序列出题干和选项，不带答案和解析", () => {
    const shown = text(quiz([
      { id: "2", type: "short_answer", prompt: "写一写理由", options: null, order: 2 },
      { id: "1", type: "single_choice", prompt: "分散投资的作用？", options: [{ id: "A", text: "分散风险" }, { id: "B", text: "保证盈利" }], order: 1, explanation: "不得提前泄露的解析", correctOptionIds: ["A"] },
    ]));
    expect(shown).toBe("|回看题目|第 1 题|分散投资的作用？|A. 分散风险|B. 保证盈利|第 2 题|写一写理由|");
  });
  it("判断题和作答页一样写「正确 / 错误」，没存选项的也写", () => {
    expect(text(quiz([{ id: "1", type: "true_false", prompt: "对不对", options: null, order: 0 }]))).toContain("|正确|错误|");
    expect(text(quiz([{ id: "1", type: "true_false", prompt: "对不对", options: [{ id: "A", text: "正确" }, { id: "B", text: "错误" }], order: 0 }]))).toContain("|正确|错误|");
  });
  it("主观题带上作答要求；自适应测验一题一题出，没有整份可看", () => {
    expect(text({ taskType: "subjective", subjectiveConfig: { prompt: "分析这份配置" }, requirements: "至少引用两个理论" })).toBe("|回看题目|分析这份配置|作答要求|至少引用两个理论|");
    expect(text(quiz([{ id: "1", type: "single_choice", prompt: "第一题", options: null, order: 0 }], "adaptive"))).toBe("");
  });
});

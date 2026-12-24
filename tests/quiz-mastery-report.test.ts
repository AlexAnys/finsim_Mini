import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { pointResult, QuizMasteryReport, type MasteryReportPoint } from "@/components/quiz/quiz-mastery-report";

const point = (over: Partial<MasteryReportPoint>): MasteryReportPoint =>
  ({ tag: "KP-储蓄", ability: 0.75, confidence: 0.5, questionsAnswered: 2, correctAnswered: 2, classification: "掌握", ...over });

describe("诊断报告写答对几题，不写估出来的掌握度", () => {
  it("两题全对是「答对 2 / 2 题」、画满，不是 75%", () => {
    expect(pointResult(point({}))).toEqual({ percent: 100, text: "答对 2 / 2 题" });
    expect(pointResult(point({ correctAnswered: 0 }))).toEqual({ percent: 0, text: "答对 0 / 2 题" });
  });

  it("以前存下的报告没有答对几题，只写答了几题", () => {
    expect(pointResult(point({ correctAnswered: undefined }))).toEqual({ percent: 75, text: "答 2 题" });
  });

  it("页面上看不到「掌握度」和 75%", () => {
    const html = renderToStaticMarkup(createElement(QuizMasteryReport, { report: {
      totalQuestions: 2, correctCount: 2, knowledgePoints: [point({})], weakestTopics: [], recommendation: "整体掌握情况良好",
    } }));
    expect(html).toContain("答对 2 / 2 题");
    expect(html).not.toMatch(/掌握度|75%/);
  });
});

import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ExamCheckResult } from "@/components/ai-assistant/exam-check-result";
import type { PersistedAiResult } from "@/lib/hooks/use-persisted-job";

describe("AI 备课工具的结果页", () => {
  it("examCheck 收到缺 gradingTable 的旧工具结果时不崩溃并显示空表提示", () => {
    const resultWithoutGradingTable = {
      title: "教案完善结果",
      summary: "旧工具结果",
      sections: [],
      actionItems: [],
      cautions: [],
    } as unknown as PersistedAiResult;
    const element = createElement(ExamCheckResult, {
      result: resultWithoutGradingTable,
      patchResult: () => {},
      patchSection: () => {},
      viewMode: "read",
    });

    expect(() => renderToStaticMarkup(element)).not.toThrow();
    expect(renderToStaticMarkup(element)).toContain("AI 未输出逐题批改表");
  });
});

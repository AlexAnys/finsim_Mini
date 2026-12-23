import { describe, expect, it } from "vitest";
import { knowledgeSourceErrorText } from "@/lib/utils/knowledge-source-status";

describe("课程素材没处理成功时给老师看的话", () => {
  it.each(["DOCUMENT_OCR_REQUIRED", "KNOWLEDGE_SOURCE_EMPTY", "AI_TIMEOUT", "fetch failed"])("「%s」换成中文", (code) => {
    expect(knowledgeSourceErrorText(code)).toMatch(/^[^A-Z]*(PDF、Word 或 TXT)?[^A-Z]*$/);
  });
  it("本来就是中文的原样显示", () => {
    expect(knowledgeSourceErrorText("内容过长，已截取前 12 万字")).toBe("内容过长，已截取前 12 万字");
  });
});

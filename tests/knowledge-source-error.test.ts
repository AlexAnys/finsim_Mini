import { describe, expect, it } from "vitest";
import { knowledgeSourceErrorText } from "@/lib/utils/knowledge-source-status";

describe("课程素材没处理成功时给老师看的话", () => {
  it("错误代码和英文报错换成中文", () => {
    expect(knowledgeSourceErrorText("DOCUMENT_OCR_REQUIRED")).toContain("文件里的字读不出来");
    expect(knowledgeSourceErrorText("KNOWLEDGE_SOURCE_EMPTY")).toContain("没有读到文字");
    for (const raw of ["AI_TIMEOUT", "fetch failed"]) expect(knowledgeSourceErrorText(raw)).toBe("没有处理成功，可以再试一次。");
    expect(knowledgeSourceErrorText("AI 摘要暂不可用：AI_TIMEOUT")).toBe("AI 摘要暂不可用");
  });
  it("本来就是中文的原样显示", () => {
    expect(knowledgeSourceErrorText("内容过长，已截取前 12 万字")).toBe("内容过长，已截取前 12 万字");
  });
});

export type KnowledgeSourceStatus =
  | "uploaded"
  | "extracting"
  | "ocr_required"
  | "ocr_processing"
  | "processing"
  | "ai_summary_failed"
  | "ready"
  | "failed"
  | string;

const PROGRESS_STATUSES = new Set([
  "uploaded",
  "extracting",
  "ocr_processing",
  "processing",
]);

const RETRYABLE_STATUSES = new Set([
  "ai_summary_failed",
  "failed",
  "ocr_required",
  "ready",
]);

export function isKnowledgeSourceProcessing(status: KnowledgeSourceStatus) {
  return PROGRESS_STATUSES.has(status);
}

export function isKnowledgeSourceRetryable(status: KnowledgeSourceStatus) {
  return RETRYABLE_STATUSES.has(status);
}

/** 存下来的错误有的是代码（如 DOCUMENT_OCR_REQUIRED），老师看不懂，换成怎么回事和怎么办 */
export function knowledgeSourceErrorText(error: string): string {
  if (error === "DOCUMENT_OCR_REQUIRED") return "文件里的字读不出来（多半是扫描件或照片），请换成文字能复制的 PDF、Word 或 TXT 再传。";
  if (error === "KNOWLEDGE_SOURCE_EMPTY") return "文件里没有读到文字，请检查文件内容。";
  if (error.startsWith("AI 摘要暂不可用")) return "AI 摘要暂不可用";
  return /[\u4e00-\u9fff]/.test(error) ? error : "没有处理成功，可以再试一次。";
}

export function knowledgeSourceStatusLabel(status: KnowledgeSourceStatus): string {
  switch (status) {
    case "ready":
      return "可用";
    case "ai_summary_failed":
      return "AI 解析失败";
    case "ocr_required":
      return "没读出文字";
    case "failed":
      return "处理失败";
    case "extracting":
      return "正在抽取文本";
    case "ocr_processing":
      return "识别文字中";
    case "processing":
      return "AI 正在解析";
    case "uploaded":
      return "排队中";
    default:
      return "处理中";
  }
}

export function knowledgeSourceProgressPercent(status: KnowledgeSourceStatus): number {
  switch (status) {
    case "uploaded":
      return 15;
    case "extracting":
      return 35;
    case "ocr_processing":
      return 50;
    case "processing":
      return 70;
    case "ai_summary_failed":
      return 90;
    case "ready":
      return 100;
    case "ocr_required":
    case "failed":
      return 0;
    default:
      return 25;
  }
}

export function knowledgeSourceRetryLabel(status: KnowledgeSourceStatus): string {
  return status === "ready" ? "重新解析素材" : "重新 AI 解析";
}

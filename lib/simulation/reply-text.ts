/**
 * 客户回复的最终文字。去掉旧版回复末尾残留的情绪标签（如 `[MOOD: HAPPY]`）。
 * 服务器签对话凭证、浏览器显示和保存都用这一个函数，保证两边的文字逐字一致。
 */
export function normalizeReplyText(text: string): string {
  return text.replace(/\[(?:MOOD:\s*)?\w+\]\s*$/i, "").trim();
}

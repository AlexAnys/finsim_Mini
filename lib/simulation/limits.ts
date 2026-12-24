/** 一次模拟对话最多多少条（学生和客户各算一条），对话和交卷用同一个上限，不会聊得下去却交不了 */
export const MAX_TRANSCRIPT_MESSAGES = 120;
/** 学生一条消息最多多少字 */
export const MAX_MESSAGE_CHARS = 2000;
/** 评分时最多读多少字的对话，再往后的读不到。所以聊到快满就请学生交卷，不能让最后的建议白说 */
export const MAX_GRADED_CHARS = 30_000;
/** 评分时每条前面还有「理财经理: 」这样的称呼和换行 */
const SPEAKER_CHARS = 8;
/** 给客户的回复留的字数 */
const REPLY_CHARS = 1000;

/** 评分时这段对话算多少字 */
export function transcriptChars(messages: Array<{ text: string }>): number {
  return messages.reduce((sum, m) => sum + m.text.length + SPEAKER_CHARS, 0);
}

/** 再发一条（连同客户的回复）会不会超过上限：条数和总字数，哪个先到算哪个 */
export function transcriptFull(messages: Array<{ text: string }>, nextChars = 0): boolean {
  if (messages.length + 2 > MAX_TRANSCRIPT_MESSAGES) return true;
  return transcriptChars(messages) + nextChars + REPLY_CHARS + 2 * SPEAKER_CHARS > MAX_GRADED_CHARS;
}

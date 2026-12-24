type DraftMessage = { id: string; role: string; text: string };
type SavedMessage = DraftMessage & { receipt?: string; moodScore?: number };

/**
 * 存进草稿的对话：客户正在说、还没说完的那条不存。
 * 半句话没有系统凭证，刷新后留在对话里，交卷会被当成「和系统记录不符」，出不了分。
 */
export function draftableMessages<T extends DraftMessage>(messages: T[], streamingId: string | null): T[] {
  return streamingId ? messages.filter((m) => m.id !== streamingId) : messages;
}

/**
 * 打开草稿时去掉没说完的回复。以前的版本会把半句话、甚至一条空回复存进草稿，留着交卷就出不了分。
 * 说完的回复一定带着情绪分或系统凭证；第一条是开场白，本来就都没有，不动。
 * 只打开看过、还没开始说话的，开场白换成老师现在写的那句。
 */
export function restoredMessages<T extends SavedMessage>(saved: unknown, openingLine?: string): T[] {
  if (!Array.isArray(saved)) return [];
  const messages = (saved as T[]).filter((m) => typeof m?.text === "string" && m.text.trim());
  const last = messages.at(-1);
  if (messages.length === 1 && last?.role === "ai" && openingLine) return [{ ...last, text: openingLine }];
  const unfinished = messages.length > 1 && last?.role === "ai" && !last.receipt && last.moodScore === undefined;
  return unfinished ? messages.slice(0, -1) : messages;
}

/** 打开草稿时，最后一句是学生说的、还没得到回复：放回输入框，点发送就是重发 */
export function unansweredMessage<T extends DraftMessage>(messages: T[]): T | null {
  const last = messages.at(-1);
  return last?.role === "student" && last.text.trim() ? last : null;
}

/**
 * 输入框里现在的话，是不是在重发没得到回复的那句（可能改了几个字）。
 * 是就换掉那一句；学生清空后另写了一句，就两句都留着，不能悄悄删掉他说过的话。
 */
export function isResendOf(original: string, text: string): boolean {
  const old = original.trim();
  const now = text.trim();
  return now.includes(old) || old.includes(now) || sharedLength(old, now) / Math.max(old.length, 1) >= 0.7;
}

/**
 * 发这句话之前，对话里该留哪些：重发没得到回复的那句时，把原来那句换下来，对话里不会出现两遍；另写的一句就接在后面。
 * 算「聊到上限没有」也按这个算，不然快满时重发会把同一句算两遍，明明发得出去却说到上限了。
 */
export function historyBeforeSending<T extends DraftMessage>(messages: T[], unansweredId: string | null, text: string): T[] {
  const waiting = messages.at(-1);
  return waiting && waiting.id === unansweredId && isResendOf(waiting.text, text) ? messages.slice(0, -1) : messages;
}

/** 两句话按顺序对得上的字数（最长公共子序列）。只看开头几个字的话，「我建议您可以…」开头的两句会被当成同一句 */
function sharedLength(a: string, b: string): number {
  let row = new Array<number>(b.length + 1).fill(0);
  for (const ch of a) {
    const next = [0];
    for (let j = 1; j <= b.length; j++) next[j] = ch === b[j - 1] ? row[j - 1] + 1 : Math.max(row[j], next[j - 1]);
    row = next;
  }
  return row[b.length];
}

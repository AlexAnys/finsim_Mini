/** AI 客户一场对话里主动问的，一共最多几句 */
export const MAX_CLIENT_QUESTIONS = 5;

const ASKING = /怎样|咋|多少|多久|多大|几|哪|谁|为啥|吗|呢|嘛|么|还是|是不是|会不会|能不能|有没有|要不要|行不行|够不够/;

/** 一句话里真的在问的。「2592？」「房租从2200砍到500？」这种把对方的话重复一遍、不用回答的不算 */
export function questionsIn(text: string): string[] {
  const marked = text.match(/[^。！？!?\n]*[？?]+/g) ?? [];
  return marked.map((q) => q.trim()).filter((q) => ASKING.test(q) || q.length > 14);
}

/** 客户收没收住：收过就一直算收了，除非后来又看了一版方案、没同意 */
export function hasClosed(transcript: Array<{ role: string; end?: boolean; handIn?: boolean }>): boolean {
  const closed = transcript.map((m) => m.end === true).lastIndexOf(true);
  return closed >= 0 && !transcript.slice(closed + 1).some((m) => m.handIn);
}

/** 客户收住以后，页面告诉学生的那一行。最后一次看方案没同意、后来只是口头说好的，先提醒他把方案真的改好 */
export function closingNote(transcript: Array<{ role: string; end?: boolean; handIn?: boolean; objected?: boolean }>): string | undefined {
  if (!hasClosed(transcript)) return undefined;
  return transcript.filter((m) => m.handIn).at(-1)?.objected
    ? "客户没有别的问题了。说好要改的，先在方案里改好再交卷"
    : "客户没有别的问题了，没有要补充的就可以交卷";
}

/** 客户前面问过的每一句。开场白是老师写的，不算 */
export function clientQuestions(transcript: Array<{ role: string; text: string }>): string[] {
  return transcript.slice(1).flatMap((m) => (m.role === "ai" ? questionsIn(m.text) : []));
}

/** A fact-finding turn should disclose information, not swap the two roles. */
export function isInquiry(text: string) {
  return (
    /[?？]|请问|告诉我|想了解|说一说|谈谈|多少|多久|几次|什么原因/.test(text) &&
    !/建议|调整到|降到|降至|同意|确认方案|能接受|可以吗|可以么|试试|是否可行/.test(text)
  );
}

/** During streaming, keep a trailing question private until its role is clear. */
export function visiblePrefix(value: string) {
  const first = value.search(/[。！？!?\n]/);
  return first < 0 ? value : value.slice(0, first + 1);
}
export function customerAnswer(value: string) {
  const text = value.trim();
  const split = text.match(/^([\s\S]+[。！!\n])([^。！？!?\n]+[？?])$/u);
  if (!split) return text;
  // Keep questions about the proposed solution or a genuine clarification.
  const question = split[2];
  if (/能否解释|能解释|帮我|指的是|你问的是|您问的是|建议|方案|该怎么|如何调整/.test(question)) return text;
  const reversed =
    /(?:你|您)(?:自己|个人|平时|通常|一般|主要|每月|当时|家里|的)?[^。！？?]{0,18}(?:买|花|消费|收入|预算是多少|多久一次|几次|什么需要|什么动机)/.test(
      question,
    );
  return reversed ? split[1].trim() : text;
}

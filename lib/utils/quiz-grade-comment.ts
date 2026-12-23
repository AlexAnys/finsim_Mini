/**
 * 老师关了「显示正确答案」时，判断一条测验评语有没有把答案带给学生。
 *
 * 简答题的评语是 AI 自由写的（提示词里给了参考答案），所以除了看关键字，还要拿评语和参考答案对一下。
 * 宁可多遮：拿不准的算带出了答案，换成一句不带答案的固定说法；分数不受影响。
 * 只做判断和换文字，不读数据库。
 */

/** 提到这些词的评语，后面多半跟着答案 */
const ANSWER_WORDS = /(?:正确|参考|标准)答案|正解|(?:correct|reference|model|standard)\s+answers?/i;

/** 相同文字要连续这么长才算「一段较长的相同文字」；纯英文数字按字母算，要更长 */
const SHARED_RUN = 6;
const SHARED_RUN_ASCII = 12;
/** 参考答案按标点和「和、与、及」分成几个要点后，这么长的要点原样出现在评语里就算（「流动性、安全性」「复利」都要认得出） */
const POINT_MIN = 2;
const POINT_MIN_ASCII = 8;
/** 分出来的这些只是连接词，不是要点 */
const FILLER = /^(?:首先|其次|再次|然后|最后|因此|所以|因为|由于|但是|不过|同时|例如|比如|此外|另外|总之|第?[一二三四五六]是?|可以|需要|应该|包括|其中|即|如)$/;

const isAsciiWordChar = (char: string | undefined) => !!char && /[a-z0-9.]/.test(char);
const isAsciiOnly = (text: string) => /^[\x20-\x7e]*$/.test(text);

/**
 * 去掉空格和标点、统一全半角和大小写。中文连成一串；英文单词和数字之间留一个空格，
 * 小数点留着，这样「12」不会在「2012」「12.5」里被找到，「apt」不会在「adapted」里被找到。
 */
function normalize(text: string): string {
  const spaced = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/(\d),(?=\d{3}(?!\d))/g, "$1") // 1,157.63 和 1157.63 是同一个数
    .replace(/(\.\d*?)0+(?!\d)/g, "$1") // 12.50 和 12.5 也是
    .replace(/(\d)\.(?=\d)/g, "$1\u0000")
    .replace(/[^\p{L}\p{N}\u0000]+/gu, " ")
    .replace(/\u0000/g, ".")
    .trim();
  // 只在两个英文数字之间留空格
  return spaced.replace(/ /g, (_space, index: number) =>
    isAsciiWordChar(spaced[index - 1]) && isAsciiWordChar(spaced[index + 1]) ? " " : "",
  );
}

/** needle 是否完整出现在 text 里（两边不能紧挨着别的英文数字） */
function containsWhole(text: string, needle: string): boolean {
  if (!needle) return false;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
    const cutsHead = isAsciiWordChar(needle[0]) && isAsciiWordChar(text[at - 1]);
    const cutsTail = isAsciiWordChar(needle[needle.length - 1]) && isAsciiWordChar(text[at + needle.length]);
    if (!cutsHead && !cutsTail) return true;
  }
  return false;
}

/** 参考答案按标点、换行、并列的「和、与、及、或」分出的要点（已规范化） */
function answerPoints(referenceAnswer: string): string[] {
  return referenceAnswer
    .replace(/[\u2460-\u2473\u2776-\u277f]/g, "\n") // ①②③ 这类序号
    .normalize("NFKC")
    // 句号（不拆小数点）、其他标点、换行，以及中文之间的空格
    .split(/(?<!\d)\.|\.(?!\d)|[,;:!?()\[\]、，。；：！？（）\n\r]+|(?<=[^\x00-\x7f])\s+|\s+(?=[^\x00-\x7f])|以及|[和与及或]/)
    .map(normalize)
    .filter((point) => point.length >= (isAsciiOnly(point) ? POINT_MIN_ASCII : POINT_MIN) && !FILLER.test(point));
}

/** 只有一个字的答案（「是」「对」「5」「A」）：到处都会出现，只认被引号括起、紧跟在「应答 / 应为…」后面，或字母数字紧跟在「是 / 为 / 选」后面的 */
function revealsOneCharAnswer(comment: string, answer: string): boolean {
  const text = comment.normalize("NFKC").toLowerCase();
  const escaped = answer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const quoted = new RegExp(`["'“”‘’「」『』《》]\\s*${escaped}\\s*["'“”‘’「」『』《》]`);
  const told = new RegExp(`应该?(?:回答|答|填写?|选择?|为|是)?\\s*[:：]?\\s*${escaped}(?![a-z0-9.])`);
  const stated = /[a-z0-9]/.test(answer) && new RegExp(`(?:是|为|选|等于|=)\\s*${escaped}(?![a-z0-9.]|\\s*(?:分|题|点|个|条))`).test(text);
  return quoted.test(text) || told.test(text) || stated;
}

export function commentRevealsAnswer(input: {
  comment: string;
  /** 这道题的参考答案；拿不到（旧数据没有快照）时只按关键字判断 */
  referenceAnswer?: string | null;
  /** 学生自己的作答：学生已经写出来的内容，评语复述不算带出答案 */
  studentAnswer?: string | null;
  /** 题干：题目里本来就有的词，评语复述不算带出要点（完整的参考答案照样算，免得「A 和 B 选哪个」漏掉） */
  prompt?: string | null;
}): boolean {
  if (ANSWER_WORDS.test(input.comment.normalize("NFKC"))) return true;

  // 旧数据里这几项可能不是文字：一份坏数据不能让整页成绩打不开
  const words = (value: unknown) => (typeof value === "string" ? value : "");
  const reference = normalize(words(input.referenceAnswer));
  if (!reference) return false;
  const comment = normalize(input.comment);
  const student = normalize(words(input.studentAnswer));
  const prompt = normalize(words(input.prompt));

  if (reference.length === 1) {
    return !containsWhole(student, reference) && revealsOneCharAnswer(input.comment, reference);
  }

  // 评语含完整的参考答案，或其中一个要点，而学生没写出来
  // 算式类答案里的数字（如「…=1157.63」）也各算一个要点；一两位的数字太常见，不单独算
  const numbers = (reference.match(/\d[\d.]*\d/g) ?? []).filter((n) => n.length >= 3);
  if (containsWhole(comment, reference) && !containsWhole(student, reference)) return true;
  for (const piece of [...answerPoints(words(input.referenceAnswer)), ...numbers]) {
    if (containsWhole(comment, piece) && !containsWhole(student, piece) && !containsWhole(prompt, piece)) return true;
  }

  // 评语和参考答案有一段较长的相同文字，而学生没写过这段
  for (let start = 0; start + SHARED_RUN <= reference.length; start += 1) {
    let run = reference.slice(start, start + SHARED_RUN);
    if (isAsciiOnly(run)) {
      run = reference.slice(start, start + SHARED_RUN_ASCII);
      if (run.length < SHARED_RUN_ASCII) continue;
    }
    if (comment.includes(run) && !student.includes(run) && !prompt.includes(run)) return true;
  }
  return false;
}

/**
 * 关了「显示正确答案」时给学生看的评语：带出答案的换成固定说法，没带出的原样保留。
 * 满分的也查：意思答对了，评语里照样可能贴出老师的原答案。
 */
export function studentSafeQuizComment(input: {
  comment: string;
  score?: number | null;
  maxScore?: number | null;
  referenceAnswer?: string | null;
  studentAnswer?: string | null;
  prompt?: string | null;
}): string {
  const score = typeof input.score === "number" ? input.score : 0;
  const maxScore = typeof input.maxScore === "number" ? input.maxScore : 0;
  if (!commentRevealsAnswer(input)) return input.comment;
  if (maxScore > 0 && score >= maxScore) return "回答正确";
  return score > 0 ? "回答得不完整" : "回答有误";
}

// 测验选项的读法：库里有 {label, content} 和 {id, text} 两种写法，判断题的选项名也有 A/B、T/F、「正确/错误」几种。
// 学生作答、批改、老师看作答都从这里读，三处认的是同一套。

export interface QuizOptionView {
  label: string;
  content: string;
}

/** 选项名为空时按顺序补 A/B/C/D */
export function quizOptions(raw: unknown): QuizOptionView[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((option: { id?: unknown; text?: unknown; label?: unknown; content?: unknown } | null, index) => ({
    label: String(option?.label ?? option?.id ?? "").trim() || String.fromCharCode(65 + index),
    content: String(option?.content ?? option?.text ?? ""),
  }));
}

type Truth = "true" | "false";

// 从左往右看最先出现的是哪一类。双重否定（没错、无误）和「不完全正确」要排在「错」「正确」前面认
const TRUTH_WORDS =
  /(没有?错|无误|不存在错误)|(不\S{0,3}(?:正确|对|成立|是)|是(?:错|假|不)|错|误|假|反对|否|incorrect|wrong)|(正确|对|成立|真|是|correct|right)/;

/** 一段文字说的是「对」还是「错」；看不出来返回 null */
function truthOf(text: string): Truth | null {
  const t = text.trim().toLowerCase();
  if (["true", "t", "yes", "y", "√", "✓", "✔", "✅"].includes(t)) return "true";
  if (["false", "f", "no", "n", "×", "✗", "✘", "x", "❌"].includes(t)) return "false";
  const word = TRUTH_WORDS.exec(t);
  return word ? (word[2] ? "false" : "true") : null;
}

/** 判断题的两个选项各代表对还是错。只认得出一项时，另一项就是反过来；都认不出按惯例第一项是「对」 */
function optionTruths(options: QuizOptionView[]): Array<Truth | null> {
  const truths = options.map((option) => truthOf(option.content) ?? truthOf(option.label));
  if (options.length !== 2) return truths;
  const [a, b] = truths;
  if (a && b && a !== b) return truths;
  if (a && !b) return [a, a === "true" ? "false" : "true"];
  if (b && !a) return [b === "true" ? "false" : "true", b];
  return ["true", "false"];
}

/** 判断题没存选项时给「正确 / 错误」两项；存了选项但没写内容的补上内容 */
export function trueFalseOptions(raw: unknown): QuizOptionView[] {
  const options = quizOptions(raw);
  if (options.length < 2) return [{ label: "true", content: "正确" }, { label: "false", content: "错误" }];
  if (options.some((option) => option.content.trim() || truthOf(option.label))) return options;
  const truths = optionTruths(options);
  return options.map((option, i) => ({ ...option, content: truths[i] === "false" ? "错误" : "正确" }));
}

/**
 * 判断题的答案换成题目自己的选项名。学生的作答和题目的标准答案都要先过这里再比：
 * 旧作答页把答案写死成 true / false，导入和 AI 出的题也有标准答案写 true、选项却是 A/B 的，直接比会把选对判成错。
 * 本来就是题目选项名的不动；题目没存选项时统一成 true / false；认不出的原样返回。
 */
export function trueFalseLabel(value: string, raw: unknown): string {
  const options = quizOptions(raw);
  if (options.some((option) => option.label === value)) return value;
  const truth = truthOf(value);
  if (options.length < 2) return truth ?? value;
  if (truth) return options[optionTruths(options).indexOf(truth)]?.label ?? value;
  // 选项叫「正确 / 错误」、答案却写 A / B：按第几项算
  return options[["A", "B"].indexOf(value)]?.label ?? value;
}

/** 学生选的、题目标准答案，都换成同一套选项名；判断题之外原样返回 */
export function answerLabels(type: string, ids: string[] | null | undefined, options: unknown): string[] {
  return (ids ?? []).map((id) => (type === "true_false" ? trueFalseLabel(id, options) : id));
}

/** 把选项名写成人看得懂的答案。判断题的作答页不显示 A/B，只写「正确 / 错误」 */
export function answerText(type: string, ids: string[] | null | undefined, raw: unknown): string {
  const options = type === "true_false" ? trueFalseOptions(raw) : quizOptions(raw);
  return answerLabels(type, ids, raw)
    .map((id) => {
      const option = options.find((o) => o.label === id);
      if (!option) return id;
      return type === "true_false" ? option.content || option.label : quizOptionText(option);
    })
    .join("；");
}

/** 选项名和内容一样时（如「正确」）只写一遍 */
export function quizOptionText(option: QuizOptionView): string {
  return option.content && option.content !== option.label ? `${option.label}. ${option.content}` : option.label;
}

/**
 * 把写过的答案对到现在这版题上（打开草稿时、老师中途改了题时）。以前判断题存的 true / false 换成题目的选项名，学生不用重选；
 * 题删掉了、选的那项没有了的当没答，免得看着没选却算答过。before 是改之前的题：换了题型的也当没答（单选、多选互换除外），不替学生选。
 */
export function draftAnswers(
  saved: Record<string, string | string[]> | undefined,
  questions: Array<{ id: string; type: string; options?: unknown }>,
  before = questions,
): Record<string, string | string[]> {
  const answers: Record<string, string | string[]> = {};
  for (const q of questions) {
    const answer = saved?.[q.id];
    const was = before.find((b) => b.id === q.id)?.type;
    if (!answer || (was !== q.type && !(was?.endsWith("_choice") && q.type.endsWith("_choice")))) continue;
    if (q.type === "short_answer") {
      if (typeof answer === "string") answers[q.id] = answer;
      continue;
    }
    const labels = (q.type === "true_false" ? trueFalseOptions(q.options) : quizOptions(q.options)).map((o) => o.label);
    const picked = answerLabels(q.type, [answer].flat(), q.options).filter((label) => labels.includes(label));
    if (q.type === "multiple_choice") answers[q.id] = picked;
    else if (picked.length === 1) answers[q.id] = picked[0];
  }
  return answers;
}

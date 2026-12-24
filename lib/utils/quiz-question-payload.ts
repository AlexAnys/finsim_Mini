import { answerLabels } from "@/lib/utils/task-quiz-options";

export type QuizQuestionType =
  | "single_choice"
  | "multiple_choice"
  | "true_false"
  | "short_answer";

export interface QuizOptionDraft {
  id: string;
  text: string;
}

export interface QuizQuestionDraft {
  type: QuizQuestionType;
  stem: string;
  options: QuizOptionDraft[];
  correctOptionIds: string[];
  correctAnswer: string;
  points: number;
  explanation: string;
}

export interface QuizQuestionPayload {
  type: QuizQuestionType;
  prompt: string;
  options?: QuizOptionDraft[];
  correctOptionIds?: string[];
  correctAnswer?: string;
  points: number;
  order: number;
  explanation?: string;
}

const TRUE_FALSE_OPTIONS: QuizOptionDraft[] = [
  { id: "A", text: "正确" },
  { id: "B", text: "错误" },
];

function compactQuizOptions(options: QuizOptionDraft[]): QuizOptionDraft[] {
  return options
    .map((option) => ({ id: option.id.trim(), text: option.text.trim() }))
    .filter((option) => option.id && option.text);
}

export function isQuizQuestionComplete(question: QuizQuestionDraft): boolean {
  if (!question.stem.trim()) return false;
  if (question.type === "short_answer") return Boolean(question.correctAnswer.trim());
  if (question.type === "true_false") {
    return question.correctOptionIds.length === 1 &&
      ["A", "B"].includes(question.correctOptionIds[0]);
  }

  const options = compactQuizOptions(question.options);
  if (options.length < 2) return false;
  if (question.type === "single_choice" && question.correctOptionIds.length !== 1) return false;
  if (question.type === "multiple_choice" && question.correctOptionIds.length === 0) return false;
  const optionIds = new Set(options.map((option) => option.id));
  return question.correctOptionIds.every((id) => optionIds.has(id));
}

export function buildQuizQuestionPayload(
  question: QuizQuestionDraft,
  order: number,
): QuizQuestionPayload {
  const base = {
    type: question.type,
    prompt: question.stem.trim(),
    points: question.points,
    order,
    explanation: question.explanation.trim() || undefined,
  };

  if (question.type === "short_answer") {
    return { ...base, correctAnswer: question.correctAnswer.trim() || undefined };
  }

  return {
    ...base,
    options:
      question.type === "true_false"
        ? TRUE_FALSE_OPTIONS.map((option) => ({ ...option }))
        : compactQuizOptions(question.options),
    correctOptionIds: question.correctOptionIds,
  };
}

export function normalizeStoredQuizOptions(options: unknown): QuizOptionDraft[] | null {
  if (!Array.isArray(options)) return null;

  return options.map((value, index) => {
    const option = value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : {};
    const id =
      (typeof option.id === "string" ? option.id.trim() : "") ||
      (typeof option.label === "string" ? option.label.trim() : "") ||
      String.fromCharCode(65 + index);
    const text =
      typeof option.text === "string"
        ? option.text
        : typeof option.content === "string"
          ? option.content
          : "";
    return { id, text };
  });
}

// ============================================
// 任务编辑页（已建好的测验题）
// ============================================

export interface EditedQuizQuestion {
  id: string;
  type: string;
  prompt: string;
  options: QuizOptionDraft[] | null;
  correctOptionIds: string[];
  correctAnswer: string | null;
  points: number;
  difficulty?: number | null;
  explanation: string | null;
}

/** 把选项换成这种题能编辑的样子：判断题固定两个，选择题至少四个空位；旧题里用了同一个字母的，后一个换成没用过的 */
export function optionsForType(type: string, options: QuizOptionDraft[] | null): QuizOptionDraft[] | null {
  if (type === "short_answer") return options;
  const filled = compactQuizOptions(options ?? []);
  if (type === "true_false") {
    return filled.length === 2 ? filled : TRUE_FALSE_OPTIONS.map((option) => ({ ...option }));
  }
  const padded: QuizOptionDraft[] = [];
  for (const option of options ?? []) {
    padded.push(padded.some((o) => o.id === option.id) ? { ...option, id: nextOptionId([...padded, ...(options ?? [])]) } : option);
  }
  while (padded.length < 4) padded.push({ id: nextOptionId(padded), text: "" });
  return padded;
}

/** 打开编辑时的样子：选项补成能编辑的；判断题的旧答案（true / false）换成选项名，老师看得到原来定的是哪个 */
export function questionForEdit<T extends Pick<EditedQuizQuestion, "type" | "options" | "correctOptionIds">>(question: T): T {
  const options = optionsForType(question.type, normalizeStoredQuizOptions(question.options));
  return { ...question, options, correctOptionIds: answerLabels(question.type, question.correctOptionIds, options) };
}

/** 还没用过的下一个选项字母：原来的选项可能不是从 A 连着排的，不能和它们重名 */
export function nextOptionId(options: QuizOptionDraft[]): string {
  const used = new Set(options.map((option) => option.id));
  for (let i = 0; ; i++) {
    const id = String.fromCharCode(65 + i);
    if (!used.has(id)) return id;
  }
}

/** 换题型：选项跟着换；从多选换成单选、判断时只留第一个正确答案（单选框只能选一个，多出来的那个点不掉） */
export function retypeQuestion<T extends EditedQuizQuestion>(question: T, type: string): T {
  const options = optionsForType(type, question.options);
  const ids = new Set((options ?? []).map((option) => option.id));
  const correct = question.correctOptionIds.filter((id) => ids.has(id));
  return { ...question, type, options, correctOptionIds: type === "multiple_choice" ? correct : correct.slice(0, 1) };
}

type QuestionContent = { type: string; prompt: string; options?: unknown; correctOptionIds?: string[] | null; correctAnswer?: string | null };

/** 题目内容（题型、题干、选项、答案）写成一串字，内容一样这串字就一样。分值、解析不算，不影响考的是哪个知识点 */
export function questionContentKey(q: QuestionContent): string {
  return JSON.stringify([
    q.type, q.prompt.trim(), compactQuizOptions(normalizeStoredQuizOptions(q.options) ?? []),
    [...(q.correctOptionIds ?? [])].sort(), q.correctAnswer?.trim() || null,
  ]);
}

/** 题目的内容（题型、题干、选项、答案）有没有变。分值、解析不算，不影响考的是哪个知识点 */
export function sameQuestionContent(a: QuestionContent, b: QuestionContent): boolean {
  return questionContentKey(a) === questionContentKey(b);
}

/** 这道题还差什么，写全了返回 null */
export function editedQuestionProblem(question: EditedQuizQuestion, index: number): string | null {
  const name = `第 ${index + 1} 题`;
  if (!question.prompt.trim()) return `${name}还没写题干`;
  if (question.type === "short_answer") return null;
  const optionIds = new Set(compactQuizOptions(question.options ?? []).map((option) => option.id));
  if (optionIds.size < 2) return `${name}至少要写两个选项`;
  const correct = question.correctOptionIds.filter((id) => optionIds.has(id));
  if (correct.length === 0) return `${name}还没选正确答案`;
  if (question.type !== "multiple_choice" && correct.length > 1) return `${name}只能有一个正确答案`;
  return null;
}

/**
 * 编辑页保存时要发的题目。只检查新加的和改过内容的题：
 * 旧题可能本来就没有标准答案（导入时没认出来），没动过的原样发回去，不能因为它拦住整个任务的保存。
 */
export function editedQuestions(questions: EditedQuizQuestion[], saved: EditedQuizQuestion[]) {
  const byId = new Map(saved.map((question) => [question.id, question]));
  const untouched = (question: EditedQuizQuestion) => {
    const before = byId.get(question.id);
    return before && sameQuestionContent(question, questionForEdit(before)) ? before : null;
  };
  return {
    problem: questions.map((question, i) => (untouched(question) ? null : editedQuestionProblem(question, i))).find(Boolean) ?? null,
    payload: questions.map((question, i) => {
      const before = untouched(question);
      const row = buildEditedQuestionPayload(question, i);
      return before && before.type !== "short_answer" ? { ...row, options: before.options ?? undefined, correctOptionIds: before.correctOptionIds } : row;
    }),
  };
}

/** 清空的字段发 null（服务端据此清掉），没写的选项不发 */
export function buildEditedQuestionPayload(question: EditedQuizQuestion, order: number) {
  const choice = question.type !== "short_answer";
  const options = choice ? compactQuizOptions(question.options ?? []) : [];
  const optionIds = new Set(options.map((option) => option.id));
  return {
    ...(question.id.startsWith("new-") ? {} : { id: question.id }),
    type: question.type,
    prompt: question.prompt.trim(),
    options: choice ? options : undefined,
    correctOptionIds: choice ? question.correctOptionIds.filter((id) => optionIds.has(id)) : [],
    correctAnswer: question.correctAnswer?.trim() || null,
    points: question.points,
    difficulty: question.difficulty ?? undefined,
    explanation: question.explanation?.trim() || null,
    order,
  };
}

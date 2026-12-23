import { answerText } from "@/lib/utils/task-quiz-options";

// 批改抽屉左边的测验作答：题目、学生选了什么、正确答案、这题得了几分。

export interface StoredQuizAnswer {
  questionId: string;
  selectedOptionIds?: string[] | null;
  textAnswer?: string | null;
}

export interface StoredQuizQuestion {
  id: string;
  type: string;
  prompt: string;
  options?: unknown;
  correctOptionIds?: string[] | null;
  correctAnswer?: string | null;
  points?: number;
}

export interface QuizAnswerRow {
  questionId: string;
  stem: string;
  /** 空字符串 = 没作答 */
  answer: string;
  /** 老师看的参考答案；没设就是空字符串 */
  reference: string;
  score: number | null;
  maxScore: number | null;
  correct: boolean | null;
}

export function quizAnswerRows(
  questions: StoredQuizQuestion[],
  answers: StoredQuizAnswer[],
  breakdown: Array<{ questionId?: string; score?: number; maxScore?: number; correct?: boolean }>,
): QuizAnswerRow[] {
  const known = new Set(questions.map((q) => q.id));
  // 题目已经找不到的旧作答也列出来，不当成没答
  const orphans = answers.filter((a) => !known.has(a.questionId)).map((a) => ({ id: a.questionId, type: "", prompt: "" }));
  return [...questions, ...orphans].map((question: StoredQuizQuestion) => {
    const answer = answers.find((a) => a.questionId === question.id);
    const result = breakdown.find((b) => b.questionId === question.id);
    const describe = (ids: string[] | null | undefined) => answerText(question.type, ids, question.options);
    return {
      questionId: question.id,
      stem: question.prompt,
      answer: describe(answer?.selectedOptionIds) || (answer?.textAnswer ?? "").trim(),
      reference: describe(question.correctOptionIds) || (question.correctAnswer ?? "").trim(),
      score: typeof result?.score === "number" ? result.score : null,
      maxScore: result?.maxScore ?? question.points ?? null,
      correct: typeof result?.correct === "boolean" ? result.correct : null,
    };
  });
}

export function QuizAnswers({ rows }: { rows: QuizAnswerRow[] }) {
  return (
    <ol className="space-y-2.5">
      {rows.map((row, i) => (
        <li key={row.questionId} className="rounded-md border border-line bg-surface p-2.5">
          <div className="mb-1 flex items-center justify-between gap-2 text-[10.5px]">
            <span className="text-ink-5">第 {i + 1} 题</span>
            {row.score !== null && (
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                  row.correct === false && row.score === 0 ? "bg-danger-soft text-danger" : "bg-success-soft text-success-deep"
                }`}
              >
                {row.correct === null ? "" : row.correct ? "正确 · " : row.score > 0 ? "部分得分 · " : "错误 · "}
                {row.score}/{row.maxScore ?? "—"} 分
              </span>
            )}
          </div>
          {row.stem && <p className="mb-1.5 whitespace-pre-wrap text-[12px] leading-relaxed text-ink-4">{row.stem}</p>}
          <div className="text-[12.5px] text-ink-2">
            学生的答案：
            <span className="whitespace-pre-wrap font-medium">{row.answer || "（未作答）"}</span>
          </div>
          {row.reference && (
            <div className="mt-1 text-[11.5px] text-ink-5">
              参考答案：<span className="whitespace-pre-wrap">{row.reference}</span>
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

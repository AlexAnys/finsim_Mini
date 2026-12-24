import { Card, CardContent } from "@/components/ui/card";
import { quizOptions, quizOptionText, trueFalseOptions } from "@/lib/utils/task-quiz-options";

interface Task {
  taskType: string;
  requirements?: string | null;
  quizConfig?: { mode: string } | null;
  quizQuestions?: Array<{ id: string; type: string; prompt: string; options: unknown; order: number }>;
  subjectiveConfig?: { prompt: string } | null;
}

/** 判断题和作答页一样只写「正确 / 错误」，别的写「A. 内容」 */
function optionTexts(type: string, raw: unknown): string[] {
  return type === "true_false"
    ? trueFalseOptions(raw).map((option) => option.content || option.label)
    : quizOptions(raw).map(quizOptionText);
}

/** 任务关闭以后给交过的学生回看题目：只有题目，没有输入框，也不计时。自适应测验一题一题出，没有整份题目可看 */
export function ClosedTaskQuestions({ task }: { task: Task }) {
  const questions = task.taskType === "subjective"
    ? [{ id: "prompt", type: "subjective", prompt: task.subjectiveConfig?.prompt ?? "", options: null }]
    : task.quizConfig?.mode === "adaptive" ? [] : [...(task.quizQuestions ?? [])].sort((a, b) => a.order - b.order);
  if (!questions.some((q) => q.prompt)) return null;
  return (
    <Card className="mx-auto w-full max-w-lg">
      <CardContent className="space-y-4">
        <h2 className="text-sm font-semibold text-ink">回看题目</h2>
        <ol className="space-y-4 text-sm text-ink-2">
          {questions.map((q, index) => {
            const options = optionTexts(q.type, q.options);
            return (
              <li key={q.id} className="space-y-1.5">
                {questions.length > 1 && <p className="text-xs text-ink-4">第 {index + 1} 题</p>}
                <p className="whitespace-pre-wrap break-words">{q.prompt}</p>
                {options.length > 0 && (
                  <ul className="space-y-1 pl-3 text-ink-4">
                    {options.map((text, i) => <li key={i}>{text}</li>)}
                  </ul>
                )}
              </li>
            );
          })}
        </ol>
        {task.taskType === "subjective" && task.requirements && (
          <div className="space-y-1 text-sm text-ink-2">
            <h3 className="text-xs text-ink-4">作答要求</h3>
            <p className="whitespace-pre-wrap break-words">{task.requirements}</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

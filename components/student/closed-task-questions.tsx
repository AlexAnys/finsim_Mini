import { Card, CardContent } from "@/components/ui/card";
import { quizOptions } from "@/lib/utils/task-quiz-options";

interface Task {
  taskType: string;
  quizConfig?: { mode: string } | null;
  quizQuestions?: Array<{ id: string; prompt: string; options: unknown; order: number }>;
  subjectiveConfig?: { prompt: string } | null;
}

/** 任务关闭以后给交过的学生回看题目：只有题目，没有输入框，也不计时。自适应测验一题一题出，没有整份题目可看 */
export function ClosedTaskQuestions({ task }: { task: Task }) {
  const questions = task.taskType === "subjective"
    ? [{ id: "prompt", prompt: task.subjectiveConfig?.prompt ?? "", options: null }]
    : task.quizConfig?.mode === "adaptive" ? [] : [...(task.quizQuestions ?? [])].sort((a, b) => a.order - b.order);
  if (!questions.some((q) => q.prompt)) return null;
  return (
    <Card className="mx-auto w-full max-w-lg">
      <CardContent className="space-y-4">
        <h2 className="text-sm font-semibold text-ink">回看题目</h2>
        <ol className="space-y-4 text-sm text-ink-2">
          {questions.map((q, index) => (
            <li key={q.id} className="space-y-1.5">
              {questions.length > 1 && <p className="text-xs text-ink-4">第 {index + 1} 题</p>}
              <p className="whitespace-pre-wrap break-words">{q.prompt}</p>
              {Array.isArray(q.options) && q.options.length > 0 && (
                <ul className="space-y-1 pl-3 text-ink-4">
                  {quizOptions(q.options).map((option) => <li key={option.label}>{option.label}. {option.content}</li>)}
                </ul>
              )}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

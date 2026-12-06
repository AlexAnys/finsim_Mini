/**
 * 任务满分，与批改写入 Submission.maxScore 同一口径（grading.service）：
 * 测验 = 各题分值之和；模拟对话、主观题 = 评分标准分值之和。算不出来时返回 null，不要猜 100（体检 4-1）。
 */
export function taskTotalPoints(task: {
  taskType?: string | null;
  quizQuestions?: Array<{ points?: number | null }> | null;
  scoringCriteria?: Array<{ maxPoints?: number | null }> | null;
} | null | undefined): number | null {
  if (!task) return null;
  const sum = task.taskType === "quiz"
    ? (task.quizQuestions ?? []).reduce((acc, q) => acc + (Number(q.points) || 0), 0)
    : (task.scoringCriteria ?? []).reduce((acc, c) => acc + (Number(c.maxPoints) || 0), 0);
  return sum > 0 ? sum : null;
}

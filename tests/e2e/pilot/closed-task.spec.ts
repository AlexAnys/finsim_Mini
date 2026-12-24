import { test, expect, api, createPublished, objectiveQuestion } from "./fixtures";

// 老师关闭任务以后，学生再从通知、收藏的地址打开：说清楚已经结束了，不给点了也没用的「重试」，也不打开交不上去的新作答。
const KINDS = {
  simulation: { path: "/sim", title: "这个模拟已经结束了", task: { taskType: "simulation", simulationConfig: { scenario: "预算访谈", openingLine: "想每月多存一些。" }, scoringCriteria: [{ name: "风险解释", maxPoints: 100, order: 0 }] } },
  quiz: { path: "/tasks", title: "这个任务已经结束了", task: { taskType: "quiz", quizConfig: { mode: "fixed" }, quizQuestions: [objectiveQuestion("分散投资的作用？")] } },
} as const;

for (const [kind, { path, title, task }] of Object.entries(KINDS)) {
  test(`a closed ${kind} says it has ended and offers no useless retry`, async ({ pilot }) => {
    const { teacher, student } = pilot;
    const instance = await createPublished(pilot, task);
    await api(teacher.request, "post", `/api/lms/task-instances/${instance.id}/close`);

    await student.goto(`${path}/${instance.id}`);
    await expect(student.getByText(title)).toBeVisible();
    await expect(student.getByRole("button", { name: "重试" })).toHaveCount(0);
  });
}

test("a closed simulation the student already handed in points to that hand-in instead of a new conversation", async ({ pilot }) => {
  const { db, teacher, student, studentId } = pilot;
  const instance = await createPublished(pilot, KINDS.simulation.task);
  const mine = await db.submission.create({ data: { studentId, taskId: instance.taskId, taskInstanceId: instance.id, taskType: "simulation", status: "graded", score: 80, maxScore: 100, gradedAt: new Date() } });
  await api(teacher.request, "post", `/api/lms/task-instances/${instance.id}/close`);

  await student.goto(`/sim/${instance.id}`);
  await expect(student.getByText(KINDS.simulation.title)).toBeVisible();
  await expect(student.getByRole("link", { name: "看我交的那份" })).toHaveAttribute("href", `/grades?focus=${mine.id}`);
  await expect(student.getByRole("textbox")).toHaveCount(0);
});

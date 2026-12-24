import { test, expect, api, createPublished, objectiveQuestion } from "./fixtures";

// 老师关闭任务以后，学生再从通知、收藏的地址打开：说清楚已经结束了，不给点了也没用的「重试」，也不打开交不上去的新作答。
const criteria = [{ name: "风险解释", maxPoints: 100, order: 0 }];
const KINDS = {
  simulation: { path: "/sim", title: "这个模拟已经结束了", question: null, task: { taskType: "simulation", simulationConfig: { scenario: "预算访谈", openingLine: "想每月多存一些。" }, scoringCriteria: criteria } },
  // 限时的以前会接着倒数，把「剩 0 秒」记进草稿；重新开放后再做一次，一打开就自动交白卷
  quiz: { path: "/tasks", title: "这个任务已经结束了", question: "分散投资的作用？", task: { taskType: "quiz", quizConfig: { mode: "fixed", timeLimitMinutes: 10 }, quizQuestions: [objectiveQuestion("分散投资的作用？")] } },
  subjective: { path: "/tasks", title: "这个任务已经结束了", question: "分析这份资产配置", task: { taskType: "subjective", subjectiveConfig: { prompt: "分析这份资产配置", allowTextAnswer: true }, scoringCriteria: criteria } },
} as const;

for (const [kind, { path, title, question, task }] of Object.entries(KINDS)) {
  test(`a closed ${kind} says it has ended and offers no useless retry`, async ({ pilot }) => {
    const { teacher, student } = pilot;
    const instance = await createPublished(pilot, task);
    await api(teacher.request, "post", `/api/lms/task-instances/${instance.id}/close`);

    await student.goto(`${path}/${instance.id}`);
    await expect(student.getByText(title)).toBeVisible();
    await expect(student.getByRole("button", { name: "重试" })).toHaveCount(0);
  });

  test(`a closed ${kind} the student already handed in points to that hand-in instead of a blank one`, async ({ pilot }) => {
    const { db, teacher, student, studentId } = pilot;
    const instance = await createPublished(pilot, task);
    const mine = await db.submission.create({ data: { studentId, taskId: instance.taskId, taskInstanceId: instance.id, taskType: task.taskType, status: "graded", score: 80, maxScore: 100, gradedAt: new Date() } });
    if (kind === "simulation") {
      // 正在再做一次、本机有没交的对话时关闭：那段也交不上去了，不再打开
      await student.goto(`${path}/${instance.id}?redo=${mine.id}`);
      await student.getByPlaceholder("继续对话…（Enter 发送，Shift + Enter 换行）").fill("我建议先留出六个月应急资金。");
      await student.getByRole("button", { name: /^发送/ }).click();
      await expect(student.getByText(/我希望先保留应急资金/)).toBeVisible();
    }
    await api(teacher.request, "post", `/api/lms/task-instances/${instance.id}/close`);

    for (const redo of ["", `?redo=${mine.id}`]) {
      await student.goto(`${path}/${instance.id}${redo}`);
      await expect(student.getByText("这个任务已经结束了，不能再作答。")).toBeVisible();
      await expect(student.getByRole("link", { name: "看我交的那份" })).toHaveAttribute("href", `/grades?focus=${mine.id}`);
      await expect(student.getByRole("button", { name: "再做一次" })).toHaveCount(0);
      await expect(student.getByRole("textbox").or(student.getByRole("radio"))).toHaveCount(0);
      // 题目还能回看
      if (question) await expect(student.getByRole("listitem").filter({ hasText: question })).toBeVisible();
    }
  });
}

test("the overdue badge mentions the late penalty only while the task can still be handed in", async ({ pilot }) => {
  const { db, teacher } = pilot;
  const instance = await createPublished(pilot, KINDS.subjective.task);
  await db.taskInstance.update({ where: { id: instance.id }, data: { dueAt: new Date(Date.now() - 60_000) } });
  // 关闭以后学生只看得到「已经结束了」，这一行只剩老师的预览会看到
  await teacher.goto(`/tasks/${instance.id}?preview=true`);
  await expect(teacher.getByText("已过期 · 迟交扣 20%", { exact: true })).toBeVisible();
  await api(teacher.request, "post", `/api/lms/task-instances/${instance.id}/close`);
  await teacher.reload();
  await expect(teacher.getByText("已过期", { exact: true })).toBeVisible();
});

import { Prisma } from "@prisma/client";
import type { Page } from "@playwright/test";
import { test, expect, createPublished, objectiveQuestion } from "./fixtures";

// 从班级页点进去的，点一下「返回」就回到同一个班级页；没有上一页可回的，也要有地方去，不能点了没反应。
const PROMPT = "分散投资的作用？";
const quiz = (mode: "fixed" | "adaptive") => ({
  taskType: "quiz",
  quizConfig: { mode, ...(mode === "adaptive" && { maxQuestions: 2, startDifficulty: 1, difficultyStep: 1 }) },
  quizQuestions: Array.from({ length: 3 }, (_, i) => objectiveQuestion(PROMPT, i)),
});
const scoringCriteria = [{ name: "论证", maxPoints: 100, order: 0 }];
const kinds = {
  fixed: { path: "/tasks", task: quiz("fixed") },
  adaptive: { path: "/tasks", task: quiz("adaptive") },
  subjective: { path: "/tasks", task: { taskType: "subjective", subjectiveConfig: { prompt: PROMPT }, scoringCriteria } },
  simulation: { path: "/sim", task: { taskType: "simulation", simulationConfig: { scenario: "为客户配置应急储备", openingLine: PROMPT }, scoringCriteria } },
};
const classPage = (id: string) => new RegExp(`/teacher/instances/${id}$`);
const leave = (page: Page) => page.getByRole("button", { name: "返回任务", exact: true }).last().click();

test("a teacher who opens 编辑任务 from the class page gets back to that class page, published or still a draft", async ({ pilot }) => {
  const { teacher, db } = pilot;
  const instance = await createPublished(pilot, quiz("fixed"));
  const back = teacher.getByRole("link", { name: "返回班级页", exact: true });
  const edit = teacher.getByRole("button", { name: "编辑", exact: true });
  const openFromClass = async () => {
    await teacher.goto(`/teacher/instances/${instance.id}`);
    await teacher.getByRole("link", { name: "编辑任务", exact: true }).click();
    await expect(edit).toBeVisible();
  };

  await openFromClass();
  await back.click();
  await expect(teacher).toHaveURL(classPage(instance.id));

  // 改到一半时不给这个出口，免得一点就把没保存的丢了；存完就在
  await openFromClass();
  await edit.click();
  await expect(back).toHaveCount(0);
  await teacher.getByPlaceholder("第 1 题题干").fill("改过的题");
  await teacher.getByRole("button", { name: "保存", exact: true }).click();
  await expect(teacher.getByText("改过的题")).toBeVisible();
  await back.click();
  await expect(teacher).toHaveURL(classPage(instance.id));

  // 从任务列表进来的，顶上照旧只有任务列表
  await teacher.goto(`/teacher/tasks/${instance.taskId}`);
  await expect(edit).toBeVisible();
  await expect(back).toHaveCount(0);

  await db.taskInstance.update({ where: { id: instance.id }, data: { status: "draft", publishedAt: null, taskSnapshot: Prisma.DbNull } });
  await openFromClass();
  await back.click();
  await expect(teacher).toHaveURL(classPage(instance.id));
});

for (const [kind, { path, task }] of Object.entries(kinds)) {
  test(`${kind}: 返回任务 goes back to the class page after a preview, and still leads somewhere when the task was opened directly`, async ({ pilot }) => {
    const { teacher, student } = pilot;
    const instance = await createPublished(pilot, task);
    for (const [who, page, query, home] of [
      ["student", student, "", /\/tasks$/],
      ["teacher preview", teacher, "?preview=true", classPage(instance.id)],
    ] as const) {
      const direct = await page.context().newPage();
      await direct.goto(`${path}/${instance.id}${query}`);
      await expect(direct.getByText(PROMPT).first()).toBeVisible();
      await leave(direct);
      await expect.soft(direct, `${who}, opened directly`).toHaveURL(home);
      await direct.close();
    }

    await teacher.goto(`/teacher/instances/${instance.id}`);
    await teacher.getByRole("button", { name: "预览学生视角", exact: true }).click();
    await expect(teacher).toHaveURL(/preview=true$/);
    await expect(teacher.getByText(PROMPT).first()).toBeVisible();
    await leave(teacher);
    await expect(teacher, "opened from the class page").toHaveURL(classPage(instance.id));
  });
}

test("finishing a quiz that shows its answers leaves a way back, for the previewing teacher and for the student", async ({ pilot }) => {
  const { teacher, student } = pilot;
  const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "fixed", showCorrectAnswer: true }, quizQuestions: [objectiveQuestion(PROMPT)] });
  await teacher.goto(`/teacher/instances/${instance.id}`);
  await teacher.getByRole("button", { name: "预览学生视角", exact: true }).click();
  await student.goto("/dashboard");
  await student.goto(`/tasks/${instance.id}`);
  for (const [page, finish, home, grades] of [[teacher, "完成预览", classPage(instance.id), 0], [student, "提交答卷", /\/dashboard$/, 1]] as const) {
    await page.getByRole("radio", { name: /分散风险/ }).check();
    await page.getByRole("button", { name: finish, exact: true }).click();
    await expect(page.getByText(page === teacher ? "预览已完成" : "已提交，等待成绩公布")).toBeVisible();
    // 「查看成绩」去的是学生成绩页，老师预览时不给
    await expect(page.getByRole("button", { name: "查看成绩", exact: true }), finish).toHaveCount(grades);
    await leave(page);
    await expect(page, finish).toHaveURL(home);
  }
});

test("a student who hands in an adaptive quiz goes back to where it was opened from", async ({ pilot }) => {
  const { student } = pilot;
  const instance = await createPublished(pilot, quiz("adaptive"));
  await student.goto("/dashboard");
  await student.goto(`/tasks/${instance.id}`);
  for (let i = 0; i < 2; i++) {
    await student.getByRole("radio", { name: /分散风险/ }).check();
    await student.getByRole("button", { name: "提交本题", exact: true }).click();
    if (i === 0) await expect(student.getByText(/第 2 题/)).toBeVisible();
  }
  await student.getByRole("button", { name: "提交答卷", exact: true }).click();
  await expect(student.getByText("测验已提交")).toBeVisible();
  await expect(student.getByRole("button", { name: "查看成绩", exact: true })).toBeVisible();
  await leave(student);
  await expect(student, "after handing in").toHaveURL(/\/dashboard$/);
});

test("a teacher who finishes previewing an adaptive quiz is told it was a preview and not sent to the student grades page", async ({ pilot }) => {
  const { teacher } = pilot;
  const instance = await createPublished(pilot, quiz("adaptive"));
  await teacher.goto(`/teacher/instances/${instance.id}`);
  await teacher.getByRole("button", { name: "预览学生视角", exact: true }).click();
  await expect(teacher).toHaveURL(/preview=true$/);
  for (let i = 0; i < 2; i++) {
    await teacher.getByRole("radio", { name: /分散风险/ }).check();
    await teacher.getByRole("button", { name: "提交本题", exact: true }).click();
    if (i === 0) await expect(teacher.getByText(/第 2 题/)).toBeVisible();
  }
  await teacher.getByRole("button", { name: "提交答卷", exact: true }).click();
  await expect(teacher.getByText("预览已完成")).toBeVisible();
  await expect(teacher.getByText("已提交，等待成绩公布")).toHaveCount(0);
  await expect(teacher.getByText("测验已提交")).toHaveCount(0);
  await expect(teacher.getByRole("button", { name: "查看成绩", exact: true })).toHaveCount(0);
  await leave(teacher);
  await expect(teacher, "after the preview").toHaveURL(classPage(instance.id));
});

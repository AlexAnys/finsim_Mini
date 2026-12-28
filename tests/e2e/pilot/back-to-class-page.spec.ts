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

test("a teacher previewing an adaptive quiz from the class page gets back to that class page", async ({ pilot }) => {
  const { teacher } = pilot;
  const instance = await createPublished(pilot, quiz("adaptive"));
  const direct = await teacher.context().newPage();
  await direct.goto(`/tasks/${instance.id}?preview=true`);
  await expect(direct.getByText(PROMPT)).toBeVisible();
  await leave(direct);
  await expect(direct, "opened directly").toHaveURL(classPage(instance.id));
  await direct.close();

  await teacher.goto(`/teacher/instances/${instance.id}`);
  await teacher.getByRole("button", { name: "预览学生视角", exact: true }).click();
  await expect(teacher.getByText(PROMPT)).toBeVisible();
  await leave(teacher);
  await expect(teacher, "opened from the class page").toHaveURL(classPage(instance.id));
});

test("a student leaving an adaptive quiz goes back to where it was opened from, or to the task center when opened directly", async ({ pilot }) => {
  const { student } = pilot;
  const instance = await createPublished(pilot, quiz("adaptive"));
  const direct = await student.context().newPage();
  await direct.goto(`/tasks/${instance.id}`);
  await expect(direct.getByText(PROMPT)).toBeVisible();
  await leave(direct);
  await expect(direct, "opened directly").toHaveURL(/\/tasks$/);
  await direct.close();

  await student.goto("/dashboard");
  await student.goto(`/tasks/${instance.id}`);
  for (let i = 0; i < 2; i++) {
    await student.getByRole("radio", { name: /分散风险/ }).check();
    await student.getByRole("button", { name: "提交本题", exact: true }).click();
    if (i === 0) await expect(student.getByText(/第 2 题/)).toBeVisible();
  }
  await student.getByRole("button", { name: "提交答卷", exact: true }).click();
  await expect(student.getByText("测验已提交")).toBeVisible();
  await leave(student);
  await expect(student, "after handing in").toHaveURL(/\/dashboard$/);
});

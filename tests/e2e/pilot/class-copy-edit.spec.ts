import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { test, expect, api, createPublished, gradeRow, login, objectiveQuestion, submitSimulation, type Pilot } from "./fixtures";

// 老师在任务页改的就是班级正在用的那一份：没开始的学生打开是新的，已经公布的分、评语和题一个字不变。
const NEW = "老师改过的内容：先留应急资金，再谈收益。";
const scoringCriteria = [{ name: "论证", maxPoints: 100, order: 0 }];
type Work = { taskId: string; taskInstanceId: string; questionId?: string };
const send = (pilot: Pilot, { questionId, ...work }: Work, answer: Record<string, unknown>) =>
  api(pilot.student.request, "post", "/api/submissions", { requestId: randomUUID(), ...work, ...answer, ...(questionId && { answers: [{ questionId, selectedOptionIds: ["A"] }] }) });

const kinds = {
  quiz: {
    task: { quizConfig: { mode: "fixed", showCorrectAnswer: true }, quizQuestions: [{ ...objectiveQuestion("改之前的题：分散投资的作用？"), points: 5 }] },
    path: "/tasks",
    handIn: (pilot: Pilot, work: Work) => send(pilot, work, { taskType: "quiz" }),
    edit: async (teacher: Page) => {
      await teacher.getByPlaceholder("第 1 题题干").fill(NEW);
      await teacher.getByPlaceholder("解析（可选）").fill("");
    },
  },
  subjective: {
    task: { subjectiveConfig: { prompt: "改之前的题面" }, scoringCriteria },
    path: "/tasks",
    handIn: (pilot: Pilot, work: Work) => send(pilot, work, { taskType: "subjective", textAnswer: "分散投资能降低单一资产的风险。" }),
    edit: async (teacher: Page) => {
      await teacher.getByLabel("题目提示").fill(NEW);
      await teacher.getByRole("button", { name: "PDF", exact: true }).click();
    },
  },
  simulation: {
    task: { simulationConfig: { scenario: "为客户配置应急储备", openingLine: "改之前的开场白。" }, scoringCriteria },
    path: "/sim",
    handIn: async (pilot: Pilot, work: Work) => {
      await pilot.student.goto(`/sim/${work.taskInstanceId}`);
      await pilot.student.getByPlaceholder("继续对话…（Enter 发送，Shift + Enter 换行）").fill("我建议先留出六个月应急资金。");
      await pilot.student.getByRole("button", { name: /^发送/ }).click();
      await expect(pilot.student.getByText(/我希望先保留应急资金/).first()).toBeVisible();
      await submitSimulation(pilot.student, pilot.db, work.taskInstanceId);
    },
    edit: async (teacher: Page) => {
      await teacher.getByLabel("AI 开场白").fill(NEW);
      await teacher.getByLabel("核心人设").fill("谨慎、怕亏钱的退休老师");
    },
  },
} as const;

async function saveTask(teacher: Page, handedIn: number) {
  const save = () => teacher.getByRole("button", { name: "保存", exact: true }).click();
  await save();
  if (handedIn > 0) {
    const ask = teacher.getByRole("alertdialog");
    await expect(ask).toContainText(`已经有 ${handedIn} 份交了，它们的题和分都不变。正在做的学生会先看到新的，再交。`);
    await ask.getByRole("button", { name: "取消", exact: true }).click();
    await expect(ask).toHaveCount(0);
    await save();
    await ask.getByRole("button", { name: "保存", exact: true }).click();
  }
  await expect(teacher.getByRole("button", { name: "编辑", exact: true })).toBeVisible();
}

for (const [taskType, kind] of Object.entries(kinds)) {
  test(`${taskType}: the teacher edits on the task page, a student who has not started gets it, released work stays as it was`, async ({ pilot, browser }) => {
    const { teacher, student } = pilot;
    const instance = await createPublished(pilot, { taskType, ...kind.task });
    const { taskSnapshot } = await api(teacher.request, "get", `/api/lms/task-instances/${instance.id}`);
    await kind.handIn(pilot, { taskId: instance.taskId, taskInstanceId: instance.id, questionId: taskSnapshot.quizQuestions[0]?.id });
    const { id } = await gradeRow(pilot, instance.id);
    await api(teacher.request, "post", `/api/submissions/${id}/release`, { released: true });
    const released = await api(student.request, "get", `/api/submissions/${id}`);
    expect(released.score).not.toBeNull();

    await teacher.goto(`/teacher/instances/${instance.id}`);
    await teacher.getByRole("link", { name: "编辑任务", exact: true }).click();
    await teacher.getByRole("button", { name: "编辑", exact: true }).click();
    await kind.edit(teacher);
    await saveTask(teacher, 1);
    // 从「我建的任务」进来看到的是同一份，再打开还是改后的
    await teacher.goto(`/teacher/tasks/${instance.taskId}`);
    await expect(teacher.getByText(NEW)).toBeVisible();

    expect(await api(student.request, "get", `/api/submissions/${id}`)).toEqual(released);
    const classmate = await login(browser, "student2@finsim.edu.cn");
    await classmate.goto(`${kind.path}/${instance.id}`);
    await expect(classmate.getByText(NEW).first()).toBeVisible();
    await classmate.context().close();
  });
}

test("two classes: each keeps its own content, and a class edited before publishing goes out as edited", async ({ pilot, browser }) => {
  const { teacher, student, stranger, db } = pilot;
  const first = await createPublished(pilot, { taskType: "quiz", ...kinds.quiz.task });
  const { class: firstClass } = await api(teacher.request, "get", `/api/lms/task-instances/${first.id}`);
  const other = await login(browser, "student5@finsim.edu.cn");
  const { classId } = await api(other.request, "get", "/api/users/me");
  await db.courseClass.create({ data: { courseId: pilot.courseId, classId } });
  const second = await api(teacher.request, "post", "/api/lms/task-instances", { title: pilot.prefix, taskId: first.taskId, taskType: "quiz", courseId: pilot.courseId, classId, dueAt: new Date(Date.now() + 86400_000).toISOString() });
  const edit = async (prompt: string) => {
    await teacher.getByRole("button", { name: "编辑", exact: true }).click();
    await teacher.getByPlaceholder("第 1 题题干").fill(prompt);
    await saveTask(teacher, 0);
    await expect(teacher.getByText(prompt)).toBeVisible();
  };

  await teacher.goto(`/teacher/tasks/${first.taskId}?instance=${second.id}`);
  await edit("第二个班的题");
  await api(teacher.request, "post", `/api/lms/task-instances/${second.id}/publish`);
  // 不指定班级时看最近发布的那个，别的班点一下就到
  await teacher.goto(`/teacher/tasks/${first.taskId}`);
  await expect(teacher.getByText("第二个班的题")).toBeVisible();
  await teacher.getByRole("link", { name: firstClass.name, exact: true }).click();
  await expect(teacher.getByText(kinds.quiz.task.quizQuestions[0].prompt)).toBeVisible();
  await edit("第一个班的题");
  await teacher.reload();
  await expect(teacher.getByText("第一个班的题")).toBeVisible();

  for (const [page, instance, prompt] of [[student, first, "第一个班的题"], [other, second, "第二个班的题"]] as const) {
    await page.goto(`/tasks/${instance.id}`);
    await expect(page.getByText(prompt)).toBeVisible();
  }
  const denied = await stranger.request.patch(`/api/lms/task-instances/${first.id}/snapshot`, { data: { taskType: "quiz", requirements: "课外老师改的" } });
  expect(denied.status()).toBe(403);
  await other.context().close();
});

test("sending the task to another class copies what this class is using now, and the two then change separately", async ({ pilot, browser }) => {
  const { teacher, db } = pilot;
  const first = await createPublished(pilot, { taskType: "quiz", ...kinds.quiz.task });
  const other = await login(browser, "student5@finsim.edu.cn");
  const { classId } = await api(other.request, "get", "/api/users/me");
  const { name } = await db.class.findUniqueOrThrow({ where: { id: classId } });
  await db.courseClass.create({ data: { courseId: pilot.courseId, classId } });
  const { taskSnapshot } = await api(teacher.request, "get", `/api/lms/task-instances/${first.id}`);
  const change = (id: string, prompt: string) =>
    api(teacher.request, "patch", `/api/lms/task-instances/${id}/snapshot`, { taskType: "quiz", quizQuestions: [{ ...taskSnapshot.quizQuestions[0], prompt }] });
  await change(first.id, "第一个班改过错字的题");
  await db.taskInstance.update({ where: { id: first.id }, data: { releaseMode: "auto", autoReleaseAt: new Date(Date.now() + 3 * 86400_000) } });

  await teacher.goto(`/teacher/tasks/${first.taskId}`);
  await teacher.getByRole("button", { name: "再发给一个班" }).click();
  const send = teacher.getByRole("dialog");
  const publish = send.getByRole("button", { name: "发布", exact: true });
  // 课程和章节默认跟这个班一样；手机宽度也放得下
  await expect(send.getByLabel("章节")).toHaveText("第一章 / 第一节");
  await teacher.setViewportSize({ width: 375, height: 720 });
  expect(await send.evaluate((box) => box.scrollWidth <= box.clientWidth && box.getBoundingClientRect().right <= innerWidth)).toBe(true);
  await expect(publish).toBeDisabled();
  await send.getByLabel("班级").click();
  await teacher.getByRole("option", { name, exact: true }).click();
  // 过去的截止时间发不出去
  const due = send.getByLabel("截止时间");
  const twoWeeks = await due.inputValue();
  await due.fill("2026-01-01T08:00");
  await expect(publish).toBeDisabled();
  await due.fill(twoWeeks);
  await publish.click();
  // 发完就到新班那一份，学生马上看得到
  await expect(teacher).toHaveURL(new RegExp(`/teacher/tasks/${first.taskId}\\?instance=`));
  await expect(teacher.getByText(`「${name}」`)).toBeVisible();
  const second = await db.taskInstance.findFirstOrThrow({ where: { taskId: first.taskId, classId } });
  expect(second).toMatchObject({ status: "published", releaseMode: "manual", sectionId: pilot.sectionId, chapterId: pilot.chapterId });
  await other.goto(`/tasks/${second.id}`);
  await expect(other.getByText("第一个班改过错字的题")).toBeVisible();

  await change(second.id, "第二个班自己的题");
  await other.reload();
  await expect(other.getByText("第二个班自己的题")).toBeVisible();
  const mine = await api(pilot.student.request, "get", `/api/lms/task-instances/${first.id}`);
  expect(mine.task.quizQuestions[0].prompt).toBe("第一个班改过错字的题");
  await other.context().close();
});

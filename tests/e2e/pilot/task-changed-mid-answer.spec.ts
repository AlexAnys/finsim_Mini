import { test, expect, api, createPublished, gradeRow, mockURL, objectiveQuestion, type Pilot } from "./fixtures";

// 学生正做着，老师改了任务：以前交卷被拒、要自己刷新，限时到点的等于没交；改了开场白，正在对话的交上来没有分。
const NOTICE = "老师刚改了这份任务，你写的都还在，看一眼再交";
const essay = (prompt: string, order = 0) => ({ type: "short_answer", prompt, correctAnswer: "应急资金", points: 3, difficulty: 1, order });
const change = ({ teacher }: Pilot, id: string, patch: Record<string, unknown>) => api(teacher.request, "patch", `/api/lms/task-instances/${id}/snapshot`, patch);
const questionIds = async ({ teacher }: Pilot, id: string): Promise<string[]> =>
  (await api(teacher.request, "get", `/api/lms/task-instances/${id}`)).taskSnapshot.quizQuestions.map((q: { id: string }) => q.id);

test("a quiz changed while the student is answering switches in place, keeps the answers, and the next press hands it in", async ({ pilot }) => {
  const { db, student } = pilot;
  const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "fixed" }, quizQuestions: [objectiveQuestion("分散头资的作用？"), essay("先留什么？", 1), objectiveQuestion("这一题会被删掉", 2)] });
  const [first, second] = await questionIds(pilot, instance.id);
  const submit = student.getByRole("button", { name: "提交答卷" }).first();
  const radio = student.getByRole("radio", { name: /分散风险/ });
  const next = student.getByRole("button", { name: "下一题" });
  await student.goto(`/tasks/${instance.id}`);
  await radio.check();
  await next.click();
  await student.getByPlaceholder("请输入你的答案...").fill("先留六个月的生活费");
  await next.click();
  await expect(student.getByText("这一题会被删掉")).toBeVisible();
  await radio.check();

  await change(pilot, instance.id, { taskType: "quiz", quizQuestions: [{ ...objectiveQuestion("分散投资的作用？"), id: first }, { ...essay("最先要留出什么？", 1), id: second }] });
  await submit.click();
  await expect(student.getByText(NOTICE)).toBeVisible();
  expect(await db.submission.count({ where: { taskInstanceId: instance.id } })).toBe(0);
  // 换成新题：改了错字，删掉的那题没有了，写过的都在
  await expect(student.getByText("分散投资的作用？")).toBeVisible();
  await expect(radio).toBeChecked();
  await next.click();
  await expect(student.getByText("最先要留出什么？")).toBeVisible();
  await expect(student.getByPlaceholder("请输入你的答案...")).toHaveValue("先留六个月的生活费");
  await expect(next).toBeDisabled();

  await submit.click();
  await expect(student.getByText("已提交，等待成绩公布")).toBeVisible();
  const row = await gradeRow(pilot, instance.id);
  expect(Number(row.score)).toBe(5);
  expect(Number(row.maxScore)).toBe(5);
  expect(await db.submission.count({ where: { taskInstanceId: instance.id } })).toBe(1);
});

test("a question whose type changed while the page was closed counts as unanswered when the student comes back", async ({ pilot }) => {
  const { student } = pilot;
  const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "fixed" }, quizQuestions: [essay("分散投资能降低风险，对吗？")] });
  const [id] = await questionIds(pilot, instance.id);
  await student.goto(`/tasks/${instance.id}`);
  await student.getByPlaceholder("请输入你的答案...").fill("正确");
  await student.goto("/dashboard");
  await change(pilot, instance.id, { taskType: "quiz", quizQuestions: [{ id, type: "true_false", prompt: "分散投资能降低风险", options: [{ id: "A", text: "正确" }, { id: "B", text: "错误" }], correctOptionIds: ["A"], points: 2, order: 0 }] });
  await student.goto(`/tasks/${instance.id}`);
  await expect(student.getByRole("radio")).toHaveCount(2);
  await expect(student.getByRole("radio", { checked: true })).toHaveCount(0);
});

test("a timed quiz changed while the student is answering is still handed in by itself when the time runs out", async ({ pilot }) => {
  const { db, student, studentId } = pilot;
  const instance = await createPublished(pilot, { taskType: "quiz", quizConfig: { mode: "fixed", timeLimitMinutes: 10 }, quizQuestions: [objectiveQuestion("分散头资的作用？")] });
  const [first] = await questionIds(pilot, instance.id);
  // 打开时还剩 15 秒
  await student.evaluate((key) => localStorage.setItem(key, JSON.stringify({ answers: {}, timeRemaining: 15 })), `finsim_quiz_draft_${studentId}_live_${instance.id}`);
  await student.goto(`/tasks/${instance.id}`);
  await student.getByRole("radio", { name: /分散风险/ }).check();
  await change(pilot, instance.id, { taskType: "quiz", quizQuestions: [{ ...objectiveQuestion("分散投资的作用？"), id: first }] });

  // 学生什么都不点
  await expect(student.getByText("已提交，等待成绩公布")).toBeVisible({ timeout: 45_000 });
  const row = await gradeRow(pilot, instance.id);
  expect(Number(row.score)).toBe(2);
  expect(JSON.stringify(row.taskSnapshot)).toContain("分散投资的作用？");
  expect(await db.submission.count({ where: { taskInstanceId: instance.id } })).toBe(1);
});

test("an essay changed while the student is writing switches in place, keeps the text, and the next press hands it in", async ({ pilot }) => {
  const { db, student } = pilot;
  const instance = await createPublished(pilot, { taskType: "subjective", subjectiveConfig: { prompt: "说明应急储备的作用" }, scoringCriteria: [{ name: "内容", maxPoints: 100, order: 0 }] });
  const box = student.getByPlaceholder("请在此输入你的答案...");
  const submit = student.getByRole("button", { name: "提交", exact: true }).first();
  await student.goto(`/tasks/${instance.id}`);
  await box.fill("先留出六个月的生活费，再考虑投资。");
  await change(pilot, instance.id, { taskType: "subjective", subjectiveConfig: { prompt: "用一个例子说明应急储备的作用" } });

  await submit.click();
  await expect(student.getByText(NOTICE)).toBeVisible();
  await expect(student.getByText("用一个例子说明应急储备的作用")).toBeVisible();
  await expect(box).toHaveValue("先留出六个月的生活费，再考虑投资。");
  expect(await db.submission.count({ where: { taskInstanceId: instance.id } })).toBe(0);
  await submit.click();
  await expect(student.getByText("已提交，等待成绩公布")).toBeVisible();
  expect(Number((await gradeRow(pilot, instance.id)).score)).toBe(80);
  expect(await db.submission.count({ where: { taskInstanceId: instance.id } })).toBe(1);
});

test("changing the opening line and clearing the persona mid-conversation: the hand-in switches in place and is graded, not held for review", async ({ pilot }) => {
  const { db, student } = pilot;
  const OLD = "我有一笔存款，希望先了解风险。";
  const NEW = "我有一笔存款，想先弄清楚风险。";
  const PERSONA = "你说话很急，总打断别人。";
  const instance = await createPublished(pilot, {
    taskType: "simulation", simulationConfig: { scenario: "为客户配置应急储备", openingLine: "我有一比存款。", systemPrompt: PERSONA },
    scoringCriteria: [{ name: "风险解释", maxPoints: 100, order: 0 }],
  });
  const composer = student.getByPlaceholder("继续对话…（Enter 发送，Shift + Enter 换行）");
  const replies = student.getByText(/我希望先保留应急资金/);
  const personaSent = async () => (await (await fetch(mockURL + "/_requests")).json()).filter((call: unknown) => JSON.stringify(call).includes(PERSONA)).length;

  // 只打开看过、还没说话：再打开就是改过的开场白
  await student.goto(`/sim/${instance.id}`);
  await expect(student.getByText("我有一比存款。")).toBeVisible();
  await change(pilot, instance.id, { taskType: "simulation", simulationConfig: { openingLine: OLD } });
  await student.reload();
  await expect(student.getByText(OLD)).toBeVisible();
  await expect(student.getByText("我有一比存款。")).toHaveCount(0);

  await composer.fill("我建议先留出六个月应急资金。");
  await student.getByRole("button", { name: /^发送/ }).click();
  await expect(replies).toHaveCount(1);
  expect(await personaSent()).toBe(1);
  await change(pilot, instance.id, { taskType: "simulation", simulationConfig: { openingLine: NEW, systemPrompt: null } });
  await composer.fill("剩下的分散配置，并解释期限和风险。");
  await student.getByRole("button", { name: /^发送/ }).click();
  await expect(replies).toHaveCount(2);
  expect(await personaSent()).toBe(1); // 清空就是清空，不用原件里的
  await composer.fill("这句还没发出去");

  // 第一次确认：换成新的一版，留在预览页，没有提交；回去看，对话和没发的字都在
  const confirm = student.getByRole("button", { name: "确认交卷", exact: true });
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  await confirm.click();
  await expect(student.getByText(NOTICE)).toBeVisible();
  await expect(student).toHaveURL(/[?&]step=review/);
  expect(await db.submission.count({ where: { taskInstanceId: instance.id } })).toBe(0);
  await student.getByRole("button", { name: "返回修改" }).last().click();
  await expect(composer).toHaveValue("这句还没发出去");

  // 再补一句马上交，不用等「上一次交卷还在确认中」
  await student.getByRole("button", { name: /^发送/ }).click();
  await expect(replies).toHaveCount(3);
  await student.getByRole("button", { name: "交卷", exact: true }).click();
  await confirm.click();
  await expect(student.getByText("已提交，等待成绩公布")).toBeVisible();
  const row = await gradeRow(pilot, instance.id);
  expect(row.reviewReason).toBeNull();
  expect(Number(row.score)).toBe(80);
  expect(await db.submission.count({ where: { taskInstanceId: instance.id } })).toBe(1);
  const mine = await api(student.request, "get", `/api/lms/task-instances/${instance.id}`);
  expect(JSON.stringify(mine)).not.toContain(OLD); // 改掉的开场白不给学生
});

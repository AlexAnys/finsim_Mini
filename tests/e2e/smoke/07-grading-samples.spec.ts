import { execFileSync } from "node:child_process";
import { test, expect, type APIRequestContext } from "@playwright/test";
import { apiLoginAs, cleanupPublishedTaskAndInstance, getOwnClassId } from "./_setup";
import baseline from "../../grading-samples/baseline.json";
import {
  ALL_SAMPLES, GRADING_MODELS, MUST_RANK_ABOVE, QUIZ_QUESTION, QUIZ_SAMPLES, RUBRIC, SIMULATION_SAMPLES, SIMULATION_TASKS,
  SUBJECTIVE_SAMPLES, SUBJECTIVE_TASK, assetsOf, gradingFingerprint, type SimulationSample,
} from "../../grading-samples/samples";

/**
 * 固定评分样本：评分提示词或批改模型变了，就在试用站上用真的 AI 把同一批作答各批几次，和上次记下的分数放在一起。
 * 没变就只核对指纹，不调 AI。怎么用见 tests/grading-samples/README.md。
 */
const ROUNDS = Number(process.env.GRADING_SAMPLE_ROUNDS || 5);

async function data<T>(response: Awaited<ReturnType<APIRequestContext["post"]>>): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok() || body.success !== true) throw new Error(`${response.url()} → ${response.status()} ${JSON.stringify(body.error ?? body).slice(0, 300)}`);
  return body.data as T;
}

function transcriptOf(sample: SimulationSample, openingLine: string) {
  const start = Date.parse("2026-01-05T02:00:00Z");
  return [["ai", openingLine], ...sample.turns.flatMap(([student, client]) => [["student", student], ["ai", client]])]
    .map(([role, text], i) => ({ id: `m${i}`, role, text, timestamp: new Date(start + i * 60_000).toISOString() }));
}

/** 每份的平均分在不在合理范围、该高的有没有更高；记下来的基准和新批的分数用同一把尺子 */
function outOfLine(averages: Record<string, number>): string[] {
  return [
    ...ALL_SAMPLES.filter(({ id, expect: [min, max] }) => !(averages[id] >= min && averages[id] <= max)).map(({ id, expect: [min, max] }) => `${id} 平均 ${averages[id]}，应在 ${min} 到 ${max} 之间`),
    ...MUST_RANK_ABOVE.filter(([higher, lower]) => !(averages[higher] > averages[lower])).map(([higher, lower]) => `${higher}（${averages[higher]}）应该比 ${lower}（${averages[lower]}）高`),
  ];
}

/** 只作测量：试用站的库里只有编的数据；只取次数、耗时和报错的头几十个字 */
const query = (sql: string) => execFileSync("docker", ["exec", "finsim-staging-postgres", "psql", "-U", "finsim", "-d", "finsim", "-At", "-F", " | ", "-c", sql], { encoding: "utf8" });
const labels = new Map<string, string>();

test("评分提示词或批改模型变了，用固定样本比一遍分数", async ({ baseURL }) => {
  const fingerprint = gradingFingerprint();
  if (fingerprint === baseline.fingerprint) {
    console.log(`评分提示词和批改模型没变（${fingerprint}），不用重批样本`);
    expect(outOfLine(baseline.averages)).toEqual([]);
    return;
  }
  test.setTimeout(30 * 60_000); // 最慢 5 轮 × 每轮等 4 分钟，再留出收尾删除的时间
  const student = await apiLoginAs(baseURL!, "student1");
  const teacher = await apiLoginAs(baseURL!, "teacher1");
  const classId = await getOwnClassId(student);
  type Course = { id: string; classId: string | null; classes?: Array<{ classId: string }> };
  const courses = await data<{ items?: Course[] } & Course[]>(await teacher.get("/api/lms/courses?take=50"));
  const course = (courses.items ?? courses).find((item) => item.classId === classId || item.classes?.some((link) => link.classId === classId));
  if (!course) throw new Error("teacher1 没有 student1 所在班级的课程");

  const created: Array<{ taskId: string; instanceId: string; submissionIds: string[] }> = [];
  const publish = async (task: Record<string, unknown>) => {
    const name = `grading-samples-${Date.now()}-${created.length}`;
    const { id: taskId } = await data<{ id: string }>(await teacher.post("/api/tasks", { data: { taskName: name, ...task } }));
    const entry = { taskId, instanceId: "", submissionIds: [] as string[] };
    created.push(entry);
    entry.instanceId = (await data<{ id: string }>(await teacher.post("/api/lms/task-instances", {
      data: { title: name, taskId, taskType: task.taskType, classId, courseId: course.id, dueAt: new Date(Date.now() + 7 * 24 * 3600_000).toISOString() },
    }))).id;
    await data(await teacher.post(`/api/lms/task-instances/${entry.instanceId}/publish`));
    return entry;
  };
  const problems: string[] = [];
  // 老师在「AI 设置」里改过、或服务器上另外配过的，会盖过仓库里的设定；那样批出来的分数不能当基准
  const { tools } = await data<{ tools: Array<{ key: string; provider: string; model: string; temperature: number | null; thinking: string; systemPromptSuffix: string }> }>(await teacher.get("/api/ai/tool-settings"));
  const used = tools.filter(({ key }) => key in GRADING_MODELS);
  for (const tool of used) {
    const expected = GRADING_MODELS[tool.key as keyof typeof GRADING_MODELS];
    if (tool.model !== expected || tool.temperature !== null || tool.thinking !== "disabled" || tool.systemPromptSuffix) problems.push(`${tool.key} 用的不是仓库里的设定：${tool.provider} ${tool.model}，应为 ${expected}，温度、深度思考和补充要求都应为默认`);
  }
  const scores = new Map<string, number[]>(ALL_SAMPLES.map((sample) => [sample.id, []]));

  try {
    const scoringCriteria = RUBRIC.map((item, order) => ({ ...item, order }));
    const simulations = Object.fromEntries(await Promise.all(Object.entries(SIMULATION_TASKS).map(async ([key, task]) => [key, await publish({
      taskType: "simulation", requirements: task.requirements, scoringCriteria,
      simulationConfig: { scenario: task.scenario, openingLine: task.openingLine, strictnessLevel: task.strictnessLevel },
      ...(task.allocationSections ? { allocationSections: task.allocationSections.map((section, order) => ({ label: section.label, order, items: section.items.map((label, i) => ({ label, order: i })) })) } : {}),
    })])));
    const { rubric, ...subjectiveConfig } = SUBJECTIVE_TASK;
    const subjective = await publish({ taskType: "subjective", scoringCriteria: rubric.map((item, order) => ({ ...item, order })), subjectiveConfig: { ...subjectiveConfig, allowedAttachmentTypes: [] } });
    const quiz = await publish({ taskType: "quiz", quizConfig: { mode: "fixed" }, quizQuestions: [{ type: "short_answer", correctOptionIds: [], order: 0, ...QUIZ_QUESTION }] });
    const quizTask = await data<{ quizQuestions: Array<{ id: string }> }>(await teacher.get(`/api/tasks/${quiz.taskId}`));

    const jobs = [
      ...SIMULATION_SAMPLES.map((sample) => ({ sample, entry: simulations[sample.task], body: { taskType: "simulation", transcript: transcriptOf(sample, SIMULATION_TASKS[sample.task].openingLine), assets: assetsOf(sample) } })),
      ...SUBJECTIVE_SAMPLES.map((sample) => ({ sample, entry: subjective, body: { taskType: "subjective", textAnswer: sample.answer, attachments: [] } })),
      ...QUIZ_SAMPLES.map((sample) => ({ sample, entry: quiz, body: { taskType: "quiz", answers: [{ questionId: quizTask.quizQuestions[0].id, textAnswer: sample.answer }] } })),
    ];
    for (let round = 1; round <= ROUNDS; round++) {
      console.log(`第 ${round} 轮开始 ${new Date().toISOString()}`);
      await Promise.all(jobs.map(async ({ sample, entry, body }) => {
        // 一份没交上、没批成或等太久，只记下来，不影响其他样本出表
        try {
          const { id } = await data<{ id: string }>(await student.post("/api/submissions", {
            data: { requestId: crypto.randomUUID(), taskId: entry.taskId, taskInstanceId: entry.instanceId, ...body },
          }));
          entry.submissionIds.push(id);
          labels.set(id, `${round}轮 ${sample.id}`);
          let submission: ({ status: string } & Record<string, { evaluation?: { totalScore?: number; maxScore?: number } } | null>) | undefined;
          await expect.poll(async () => {
            submission = await data(await teacher.get(`/api/submissions/${id}`));
            return submission!.status;
          }, { message: "等批改", timeout: 4 * 60_000, intervals: [3_000] }).toMatch(/^(graded|failed)$/);
          // 编的对话没有系统记录，网站照样让 AI 评分，但不出正式成绩、等老师复核，所以从 AI 的评语里取分
          const { totalScore, maxScore } = submission![`${body.taskType}Submission`]?.evaluation ?? {};
          if (submission!.status !== "graded" || totalScore === undefined || !maxScore) throw new Error("AI 没批成");
          scores.get(sample.id)!.push(Math.round((totalScore / maxScore) * 100));
        } catch (error) {
          problems.push(`${sample.id} 第 ${round} 次：${(error as Error).message.split("\n")[0]}`);
        }
      }));
    }
  } finally {
    const clean = `left(regexp_replace(coalesce(error,''), '\\s+', ' ', 'g'), 160)`;
    console.log("批改任务：编号 | 状态 | 第几遍 | 建立 | 最后一遍开始 | 更新 | 报错开头");
    for (const row of query(`select "entityId", status, attempts, to_char("createdAt",'HH24:MI:SS'), to_char("startedAt",'HH24:MI:SS'), to_char("updatedAt",'HH24:MI:SS'), ${clean} from "AsyncJob" where type='submission_grade' order by "createdAt"`).trim().split("\n")) console.log(row.replace(/^\S+/, (id) => labels.get(id) ?? "别的"));
    console.log("请求 AI：编号 | 功能 | 模型 | 状态 | 备用 | 带提示重问 | 开始 | 秒 | 输出 token | 报错开头");
    for (const row of query(`select coalesce(metadata->>'submissionId','-'), feature, model, status, metadata->>'fallback', metadata->>'evidenceRetry', to_char("createdAt",'HH24:MI:SS'), round("latencyMs"/1000.0,1), "outputTokens", ${clean} from "AiRun" where feature in ('evaluation','quizGrade','subjectiveGrade') order by "createdAt"`).trim().split("\n")) console.log(row.replace(/^\S+/, (id) => labels.get(id) ?? "别的"));
    for (const { taskId, instanceId, submissionIds } of created) await cleanupPublishedTaskAndInstance(teacher, taskId, instanceId, submissionIds);
    await Promise.all([student.dispose(), teacher.dispose()]);
  }

  const average = (id: string) => {
    const list = scores.get(id)!;
    return list.length ? Math.round((list.reduce((sum, value) => sum + value, 0) / list.length) * 10) / 10 : Number.NaN;
  };
  const before = baseline.averages as Record<string, number>;
  const averages = Object.fromEntries(ALL_SAMPLES.map(({ id }) => [id, average(id)]));
  problems.push(...outOfLine(averages));
  console.log(["", `批改设定：${used.map(({ key, provider, model }) => `${key} = ${provider} ${model}`).join("；")}`, "样本 | 上次平均 | 这次平均 | 这次每次的分（百分制）",
    ...ALL_SAMPLES.map(({ id }) => `${id} | ${before[id] ?? "没有"} | ${averages[id]} | ${scores.get(id)!.join("、")}`), "",
    ...(problems.length ? ["这次的分数有问题（见下面的报错），不能当基准"] : ["这次的分数和上次差不多，或负责人认可了这样变，就把下面这段写进 tests/grading-samples/baseline.json：",
      JSON.stringify({ fingerprint, recordedAt: new Date().toISOString().slice(0, 10), averages })])].join("\n"));
  problems.push("评分提示词或批改模型变了，这次的分数还没写进 baseline.json（见上面的表）；写进去再推一次，这项检查才会通过");
  expect(problems).toEqual([]);
});

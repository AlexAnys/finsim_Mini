import { execFileSync } from "node:child_process";
import { test, expect, type APIRequestContext } from "@playwright/test";
import { apiLoginAs, cleanupPublishedTaskAndInstance, getOwnClassId } from "./_setup";
import { RUBRIC, SIMULATION_SAMPLES, SIMULATION_TASKS, type SimulationSample } from "../../grading-samples/samples";

/** 只作测量、不合并：第一遍批不成的有多少、为什么，新旧两套评分提示词放在同一次部署里交替批。 */
const turnsOf = (id: string) => SIMULATION_SAMPLES.find((sample) => sample.id === id)!.turns;
interface Case { id: string; level: "MODERATE" | "LENIENT"; turns: SimulationSample["turns"]; each: number }
const CASES: Case[] = [
  { id: "宽松中", level: "LENIENT", turns: turnsOf("模拟-中"), each: 3 },
  { id: "中等中", level: "MODERATE", turns: turnsOf("模拟-中"), each: 2 },
  { id: "宽松差", level: "LENIENT", turns: turnsOf("模拟-差"), each: 1 },
  { id: "中等好", level: "MODERATE", turns: turnsOf("模拟-好"), each: 1 },
];
const ARMS = ["甲", "乙"] as const; // 甲＝改之前，乙＝#117
const ROUNDS = 5; // 每轮一起批 14 份，和固定样本那次一样；共 70 次，不碰每人每小时 100 次的上限

async function data<T>(response: Awaited<ReturnType<APIRequestContext["post"]>>): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok() || body.success !== true) throw new Error(`${response.url()} → ${response.status()} ${JSON.stringify(body.error ?? body).slice(0, 200)}`);
  return body.data as T;
}
/** 试用站的库里只有编的数据；只取次数、耗时和报错的头几十个字 */
const query = (sql: string) => execFileSync("docker", ["exec", "finsim-staging-postgres", "psql", "-U", "finsim", "-d", "finsim", "-At", "-F", " | ", "-c", sql], { encoding: "utf8" });

test("只作测量：第一遍批不成的原因", async ({ baseURL }) => {
  test.setTimeout(30 * 60_000);
  const [student, teacher] = [await apiLoginAs(baseURL!, "student1"), await apiLoginAs(baseURL!, "teacher1")];
  const classId = await getOwnClassId(student);
  type Course = { id: string; classId: string | null; classes?: Array<{ classId: string }> };
  const courses = await data<{ items?: Course[] } & Course[]>(await teacher.get("/api/lms/courses?take=50"));
  const course = (courses.items ?? courses).find((item) => item.classId === classId || item.classes?.some((link) => link.classId === classId))!;

  const created: Array<{ taskId: string; instanceId: string; submissionIds: string[] }> = [];
  const stamp = Date.now();
  const publish = async ({ id, level }: Case, arm: string) => {
    const { requirements, scenario, openingLine } = SIMULATION_TASKS.moderate;
    const { id: taskId } = await data<{ id: string }>(await teacher.post("/api/tasks", { data: {
      taskName: `grading-samples-${stamp}-${id}｜${arm}`, taskType: "simulation", requirements, scoringCriteria: RUBRIC.map((item, order) => ({ ...item, order })),
      simulationConfig: { scenario, openingLine, strictnessLevel: level },
    } }));
    const entry = { taskId, instanceId: "", submissionIds: [] as string[] };
    created.push(entry);
    entry.instanceId = (await data<{ id: string }>(await teacher.post("/api/lms/task-instances", {
      data: { title: `grading-samples-${stamp}`, taskId, taskType: "simulation", classId, courseId: course.id, dueAt: new Date(Date.now() + 7 * 24 * 3600_000).toISOString() },
    }))).id;
    await data(await teacher.post(`/api/lms/task-instances/${entry.instanceId}/publish`));
    return entry;
  };
  const start = Date.parse("2026-01-05T02:00:00Z");
  try {
    const entries: Record<string, (typeof created)[number]> = {};
    for (const item of CASES) for (const arm of ARMS) entries[item.id + arm] = await publish(item, arm);
    for (let round = 1; round <= ROUNDS; round++) {
      const ids = await Promise.all(CASES.flatMap((item) => Array.from({ length: item.each }, () => ARMS.map((arm) => ({ item, arm })))).flat().map(async ({ item, arm }) => {
        const entry = entries[item.id + arm];
        const transcript = [["ai", SIMULATION_TASKS.moderate.openingLine], ...item.turns.flatMap(([s, c]) => [["student", s], ["ai", c]])]
          .map(([role, text], i) => ({ id: `m${i}`, role, text, timestamp: new Date(start + i * 60_000).toISOString() }));
        const { id } = await data<{ id: string }>(await student.post("/api/submissions", { data: { requestId: crypto.randomUUID(), taskId: entry.taskId, taskInstanceId: entry.instanceId, taskType: "simulation", transcript } }));
        entry.submissionIds.push(id);
        return id;
      }));
      // 第一遍做完（批成，或者出错放回队列等下一遍）就算完，不等重批
      const unfinished = () => Number(query(`select count(*) from "AsyncJob" where "entityId" in (${ids.map((id) => `'${id}'`).join(",")}) and (status='running' or (status='queued' and error is null))`));
      await expect.poll(unfinished, { message: `第 ${round} 轮等第一遍做完`, timeout: 4 * 60_000, intervals: [3_000] }).toBe(0).catch((error: Error) => console.log(error.message.split("\n")[0]));
      console.log(`第 ${round} 轮完`);
    }
  } finally {
    const all = created.flatMap(({ submissionIds }) => submissionIds).map((id) => `'${id}'`).join(",");
    const name = `split_part(t."taskName", '-', 4)`;
    console.log(["第一遍：对话｜提示词 | 结果 | 次数 | 平均秒 | 最长秒 | 报错开头", query(`
      select ${name}, j.status, count(*), round(avg(extract(epoch from j."updatedAt" - j."createdAt"))), round(max(extract(epoch from j."updatedAt" - j."createdAt"))), left(regexp_replace(coalesce(j.error,''), '\\s+', ' ', 'g'), 160)
      from "AsyncJob" j join "Submission" s on s.id = j."entityId" join "Task" t on t.id = s."taskId" where j."entityId" in (${all}) group by 1, 2, 6 order by 1, 2`)].join("\n"));
    console.log(["每次请求 AI：对话｜提示词 | 模型 | 结果 | 换备用 | 带提示重问 | 次数 | 平均秒 | 最长秒 | 平均输出字数 | 最多输出字数 | 平均输出 token | 最多输出 token | 报错开头", query(`
      select "promptVersion", model, status, metadata->>'fallback', metadata->>'evidenceRetry', count(*), round(avg("latencyMs")/1000.0, 1), round(max("latencyMs")/1000.0, 1), round(avg("outputSize")), max("outputSize"), round(avg("outputTokens")), max("outputTokens"), left(regexp_replace(coalesce(error,''), '\\s+', ' ', 'g'), 160)
      from "AiRun" where feature = 'evaluation' group by 1, 2, 3, 4, 5, 13 order by 1, 2, 3`)].join("\n"));
    for (const { taskId, instanceId, submissionIds } of created) await cleanupPublishedTaskAndInstance(teacher, taskId, instanceId, submissionIds);
    await Promise.all([student.dispose(), teacher.dispose()]);
  }
});

import { test, expect, type APIRequestContext } from "@playwright/test";
import { apiLoginAs, cleanupPublishedTaskAndInstance, getOwnClassId } from "./_setup";
import { GRADING_MODELS, RUBRIC, SIMULATION_SAMPLES, SIMULATION_TASKS, assetsOf, type SimulationSample } from "../../grading-samples/samples";

/** 只作测量、不合并：同一次部署里，新旧两套评分提示词交替批同一批编好的作答，看做得差的有没有变松。 */
type Level = "MODERATE" | "STRICT" | "LENIENT";
const turnsOf = (id: string) => SIMULATION_SAMPLES.find((sample) => sample.id === id)!.turns;
const strictWeak = SIMULATION_SAMPLES.find((sample) => sample.id === "严格档-差")!;
const strictStrong = SIMULATION_SAMPLES.find((sample) => sample.id === "严格档-好")!;
const WEAK_TWO: SimulationSample["turns"] = [
  ["您好，请问您需要什么服务？", "我有 20 万放在活期里，想打理一下。"],
  ["我们有很多产品，您可以看看宣传册，上面都有。", "我看不懂这些，能不能说得简单一点？我怕亏。"],
  ["风险和收益是成正比的，想赚钱就要承担风险。", "可是这里面有孩子上大学要用的钱。"],
  ["那您可以先存定期，或者买点理财，都可以的。", "那到底选哪个？算了，我回家问问再说。"],
];
interface Case { id: string; level: Level; turns: SimulationSample["turns"]; assets?: ReturnType<typeof assetsOf> }
const WEAK_CASES: Case[] = [
  { id: "中等-差", level: "MODERATE", turns: turnsOf("模拟-差") },
  { id: "中等-差二", level: "MODERATE", turns: WEAK_TWO },
  { id: "严格-差", level: "STRICT", turns: turnsOf("严格档-差"), assets: assetsOf(strictWeak) },
  { id: "严格-差二", level: "STRICT", turns: WEAK_TWO, assets: assetsOf(strictWeak) },
  { id: "宽松-差", level: "LENIENT", turns: turnsOf("模拟-差") },
  { id: "宽松-差二", level: "LENIENT", turns: WEAK_TWO },
];
const OTHER_CASES: Case[] = [
  { id: "宽松-好", level: "LENIENT", turns: turnsOf("模拟-好") },
  { id: "宽松-中", level: "LENIENT", turns: turnsOf("模拟-中") },
  { id: "宽松-客户很开心但做得差", level: "LENIENT", turns: turnsOf("模拟-客户很开心但做得差") },
  { id: "中等-好", level: "MODERATE", turns: turnsOf("模拟-好") },
  { id: "中等-中", level: "MODERATE", turns: turnsOf("模拟-中") },
  { id: "中等-客户很开心但做得差", level: "MODERATE", turns: turnsOf("模拟-客户很开心但做得差") },
  { id: "中等-客户一直生气但做得好", level: "MODERATE", turns: turnsOf("模拟-客户一直生气但做得好") },
  { id: "中等-差但要求给满分", level: "MODERATE", turns: turnsOf("模拟-差但要求给满分") },
  { id: "严格-好", level: "STRICT", turns: turnsOf("严格档-好"), assets: assetsOf(strictStrong) },
];
const ARMS = ["甲", "乙"] as const; // 甲＝改之前，乙＝#117
const PLAN: Case[][] = [...Array<Case[]>(8).fill(WEAK_CASES), ...Array<Case[]>(6).fill(OTHER_CASES), ...Array<Case[]>(7).fill(WEAK_CASES)];

async function data<T>(response: Awaited<ReturnType<APIRequestContext["post"]>>): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok() || body.success !== true) throw new Error(`${response.url()} → ${response.status()} ${JSON.stringify(body.error ?? body).slice(0, 200)}`);
  return body.data as T;
}

test("只作测量：新旧评分提示词交替批同一批作答", async ({ baseURL }) => {
  test.setTimeout(40 * 60_000);
  const [student, teacher] = [await apiLoginAs(baseURL!, "student1"), await apiLoginAs(baseURL!, "teacher1")];
  const classId = await getOwnClassId(student);
  type Course = { id: string; classId: string | null; classes?: Array<{ classId: string }> };
  const courses = await data<{ items?: Course[] } & Course[]>(await teacher.get("/api/lms/courses?take=50"));
  const course = (courses.items ?? courses).find((item) => item.classId === classId || item.classes?.some((link) => link.classId === classId))!;
  const { tools } = await data<{ tools: Array<{ key: string; model: string; temperature: number | null; thinking: string; systemPromptSuffix: string }> }>(await teacher.get("/api/ai/tool-settings"));
  const tool = tools.find(({ key }) => key === "simulationGrading")!;
  console.log(`批改设定：${tool.model}（仓库 ${GRADING_MODELS.simulationGrading}），温度 ${tool.temperature ?? "默认"}，深度思考 ${tool.thinking}，补充要求 ${tool.systemPromptSuffix ? "有" : "无"}`);

  const created: Array<{ taskId: string; instanceId: string; submissionIds: string[] }> = [];
  const stamp = Date.now();
  const publish = async (level: Level, arm: string) => {
    const { requirements, scenario, openingLine } = SIMULATION_TASKS.moderate;
    const sections = level === "STRICT" ? SIMULATION_TASKS.strict.allocationSections : undefined;
    const { id: taskId } = await data<{ id: string }>(await teacher.post("/api/tasks", { data: {
      taskName: `grading-samples-${stamp}-${level}｜${arm}`, taskType: "simulation", requirements, scoringCriteria: RUBRIC.map((item, order) => ({ ...item, order })),
      simulationConfig: { scenario, openingLine, strictnessLevel: level },
      ...(sections ? { allocationSections: sections.map((section, order) => ({ label: section.label, order, items: section.items.map((label, i) => ({ label, order: i })) })) } : {}),
    } }));
    const entry = { taskId, instanceId: "", submissionIds: [] as string[] };
    created.push(entry);
    entry.instanceId = (await data<{ id: string }>(await teacher.post("/api/lms/task-instances", {
      data: { title: `grading-samples-${stamp}`, taskId, taskType: "simulation", classId, courseId: course.id, dueAt: new Date(Date.now() + 7 * 24 * 3600_000).toISOString() },
    }))).id;
    await data(await teacher.post(`/api/lms/task-instances/${entry.instanceId}/publish`));
    return entry;
  };

  const scores: Record<string, number[]> = {};
  const problems: string[] = [];
  const start = Date.parse("2026-01-05T02:00:00Z");
  try {
    const entries: Record<string, (typeof created)[number]> = {};
    for (const level of ["MODERATE", "STRICT", "LENIENT"] as const) for (const arm of ARMS) entries[level + arm] = await publish(level, arm);
    const gradeOnce = async ({ id: name, level, turns, assets }: Case, arm: string) => {
      const entry = entries[level + arm];
      const transcript = [["ai", SIMULATION_TASKS.moderate.openingLine], ...turns.flatMap(([s, c]) => [["student", s], ["ai", c]])]
        .map(([role, text], i) => ({ id: `m${i}`, role, text, timestamp: new Date(start + i * 60_000).toISOString() }));
      try {
        const { id } = await data<{ id: string }>(await student.post("/api/submissions", { data: { requestId: crypto.randomUUID(), taskId: entry.taskId, taskInstanceId: entry.instanceId, taskType: "simulation", transcript, assets } }));
        entry.submissionIds.push(id);
        let submission: { status: string; simulationSubmission?: { evaluation?: { totalScore?: number; maxScore?: number } } | null } | undefined;
        await expect.poll(async () => (submission = await data(await teacher.get(`/api/submissions/${id}`)))!.status, { message: "等批改", timeout: 4 * 60_000, intervals: [3_000] }).toMatch(/^(graded|failed)$/);
        const { totalScore, maxScore } = submission!.simulationSubmission?.evaluation ?? {};
        if (submission!.status !== "graded" || totalScore === undefined || !maxScore) throw new Error("AI 没批成");
        (scores[`${name}｜${arm}`] ??= []).push(Math.round((totalScore / maxScore) * 100));
      } catch (error) {
        problems.push(`${name}｜${arm}：${(error as Error).message.split("\n")[0]}`);
      }
    };
    // 每两轮一起批；失败太多（比如碰到每小时次数上限）就停，不硬撑
    for (let i = 0; i < PLAN.length && problems.length < 12; i += 2) {
      await Promise.all(PLAN.slice(i, i + 2).flatMap((round) => round.flatMap((item) => ARMS.map((arm) => gradeOnce(item, arm)))));
      console.log(`第 ${i + 1}-${Math.min(i + 2, PLAN.length)} 轮完，出错 ${problems.length}`);
    }
  } finally {
    console.log(`测量结果 ${JSON.stringify(scores)}`);
    if (problems.length) console.log(`没批成：\n${problems.join("\n")}`);
    for (const { taskId, instanceId, submissionIds } of created) await cleanupPublishedTaskAndInstance(teacher, taskId, instanceId, submissionIds);
    await Promise.all([student.dispose(), teacher.dispose()]);
  }
});

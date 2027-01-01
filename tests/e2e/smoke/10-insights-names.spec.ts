import { execFileSync } from "node:child_process";
import { expect, test, type APIResponse } from "@playwright/test";
import { apiLoginAs, cleanupPublishedTaskAndInstance, getOwnClassId } from "./_setup";

/** 四种学情分析发给 AI 的是学生代号。用真 AI 各跑一次：老师看到的要换回姓名、不留代号、不出现英文字段名，建议不为空。只在换名的代码、这几种提示词或模型变了时才跑，不然不调 AI。 */
const WATCHED = ["lib/ai/deidentify.ts", ...["insights-aggregate", "scope-insights", "weekly-insight"].map((name) => `lib/ai/prompts/${name}.ts`), ":(glob)lib/ai/text-model*"];
const changed = () => execFileSync("git", ["diff", "--name-only", "origin/main...HEAD", "--", ...WATCHED], { encoding: "utf8" }).trim();

const SAMPLES = [
  { account: "student1", name: "张三", feedback: "张三没有先问客户几年内要用这笔钱，就推荐了股票基金，风险只提了一句。" },
  { account: "student2", name: "李四", feedback: "李四和张三一样，没问清客户能接受多大的亏损，也漏了风险提示。" },
  { account: "student3", name: "王五", feedback: "王五问到了孩子留学的时间，但没有说明基金可能会亏本。" },
] as const;
/** 没换回来的代号；「张三、02」是「学生S01、02」只换回了头一个 */
const LEFTOVER = /(?<![A-Za-z\d])S\s?\d+|SUB\s?\d|EV\s?\d|[、和及]\s?0\d/i;
/** 发给 AI 的数据里的英文名被原样写给了老师，如「studentInterventionsTop 显示…因 not_submitted」「score 为 null」 */
const FIELD_NAME = /(?<![A-Za-z\d_])(?:[a-z]{2,}(?:[A-Z][a-z\d]*)+|[a-z]+(?:_[a-z\d]+)+|null|undefined)(?![A-Za-z\d_])/;

async function data<T>(response: APIResponse): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok() || body.success !== true) throw new Error(`${response.url()} → ${response.status()} ${JSON.stringify(body.error ?? body).slice(0, 300)}`);
  return body.data as T;
}

test("smoke-10 学情分析换得回学生姓名，不留代号", async ({ baseURL }) => {
  if (!changed()) {
    console.log("换名的代码、学情分析的提示词和模型都没变，不调 AI");
    return;
  }
  const teacher = await apiLoginAs(baseURL!, "teacher1");
  const students = await Promise.all(SAMPLES.map(({ account }) => apiLoginAs(baseURL!, account)));
  const slow = { timeout: 120_000 };
  let taskId = "", instanceId = "";
  const submissionIds: string[] = [];
  try {
    const classId = await getOwnClassId(students[0]);
    type Course = { id: string; classId: string | null };
    const courses = await data<{ items?: Course[] } & Course[]>(await teacher.get("/api/lms/courses?take=50"));
    const courseId = (courses.items ?? courses).find((course) => course.classId === classId)!.id;
    const title = `smoke-10-${Date.now()}`;
    taskId = (await data<{ id: string }>(await teacher.post("/api/tasks", { data: {
      taskType: "simulation", taskName: title, requirements: "了解客户需求，讲清风险",
      simulationConfig: { scenario: "你是王女士，想为孩子留学存钱，不想亏本金。", openingLine: "你好，我有一些积蓄想做投资。" },
      scoringCriteria: [{ name: "需求了解", maxPoints: 60, order: 0 }, { name: "风险提示", maxPoints: 40, order: 1 }],
    } }))).id;
    instanceId = (await data<{ id: string }>(await teacher.post("/api/lms/task-instances", { data: {
      title, taskId, taskType: "simulation", classId, courseId, dueAt: new Date(Date.now() + 7 * 24 * 3600_000).toISOString(),
    } }))).id;
    await data(await teacher.post(`/api/lms/task-instances/${instanceId}/publish`));
    const { scoringCriteria } = await data<{ scoringCriteria: Array<{ id: string; maxPoints: number }> }>(await teacher.get(`/api/tasks/${taskId}`));
    const studentIds: string[] = [];
    for (const [i, { feedback }] of SAMPLES.entries()) {
      studentIds.push((await data<{ id: string }>(await students[i].get("/api/users/me"))).id);
      const { id } = await data<{ id: string }>(await students[i].post("/api/submissions", { data: {
        requestId: crypto.randomUUID(), taskType: "simulation", taskId, taskInstanceId: instanceId,
        transcript: ["你好，我有一些积蓄想做投资。", "建议您把这笔钱都放进股票基金，长期看收益比较高。"].map((text, turn) => ({
          id: `m${turn}`, role: turn ? "student" : "ai", text, timestamp: new Date().toISOString(),
        })),
      } }));
      submissionIds.push(id);
      const rubricBreakdown = scoringCriteria.map((item) => ({ criterionId: item.id, score: Math.round(item.maxPoints * 0.3), maxScore: item.maxPoints, comment: feedback }));
      await data(await teacher.post(`/api/submissions/${id}/grade`, { data: { score: 30, maxScore: 100, feedback, rubricBreakdown } }));
      await data(await teacher.post(`/api/submissions/${id}/release`, { data: { released: true } }));
    }

    type Issue = { title: string; description: string };
    type Point = Record<string, string>;
    const { commonIssues: task } = await data<{ commonIssues: { commonIssues: Issue[]; highlights: Array<{ quote: string }> } }>(await teacher.post(`/api/lms/task-instances/${instanceId}/insights/aggregate`, { data: { force: true }, ...slow }));
    const { simulation, teachingAdvice: advice } = await data<{
      simulation: { source: string; notice?: string; commonIssues: Issue[] };
      teachingAdvice: { source: string; notice?: string; knowledgeGoals: Point[]; skillGoals: Point[]; pedagogyAdvice: Point[]; nextSteps: Point[]; focusGroups: Array<{ group: string; action: string; evidence: string; studentIds: string[] }> };
    }>(await teacher.post(`/api/lms/analytics-v2/scope-insights?courseId=${courseId}&taskInstanceId=${instanceId}`, slow));
    const { payload: weekly } = await data<{ payload: { aiUnavailable?: boolean; highlightSummary: string; upcomingClassRecommendations: Array<{ recommendation: string }> } }>(await teacher.get("/api/lms/weekly-insight?force=true", slow));

    const issueTexts = (issues: Issue[]) => issues.flatMap(({ title, description }) => [title, description]);
    const written = {
      任务洞察: [...issueTexts(task.commonIssues), ...task.highlights.map(({ quote }) => quote)],
      共性问题: issueTexts(simulation.commonIssues),
      教学建议: [
        ...[advice.knowledgeGoals, advice.skillGoals, advice.pedagogyAdvice, advice.nextSteps].flat().flatMap((row) => Object.values(row)),
        ...advice.focusGroups.flatMap(({ group, action, evidence }) => [group, action, evidence]),
      ],
      本周洞察: [weekly.highlightSummary, ...weekly.upcomingClassRecommendations.map(({ recommendation }) => recommendation)],
    };
    console.log(JSON.stringify(written, null, 1)); // 只有演示数据，留着给人看 AI 写成了什么样

    // AI 没成时页面显示的是程序写的固定话，那不算数
    expect([simulation.source, advice.source, weekly.aiUnavailable ?? false]).toEqual(["fresh", "fresh", false]);
    for (const [kind, texts] of Object.entries(written)) {
      expect(texts.filter((text) => text.trim()), `${kind}不为空`).not.toEqual([]);
      expect(texts.filter((text) => LEFTOVER.test(text)), `${kind}里没换回来的代号`).toEqual([]);
      expect(texts.filter((text) => FIELD_NAME.test(text)), `${kind}里的英文字段名`).toEqual([]);
    }
    for (const list of [advice.knowledgeGoals, advice.pedagogyAdvice, advice.focusGroups, advice.nextSteps, weekly.upcomingClassRecommendations]) expect(list.length).toBeGreaterThan(0);
    // 文字里换回了姓名，教学建议的名单也对得上人
    expect(SAMPLES.filter(({ name }) => JSON.stringify(written).includes(name))).not.toEqual([]);
    expect(advice.focusGroups.flatMap((group) => group.studentIds).filter((id) => studentIds.includes(id))).not.toEqual([]);
  } finally {
    if (taskId) await cleanupPublishedTaskAndInstance(teacher, taskId, instanceId, submissionIds);
    await Promise.all([teacher, ...students].map((context) => context.dispose()));
  }
});

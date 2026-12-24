import { test } from "@playwright/test";
import { apiLoginAs } from "./_setup";

/** 只作测量、不合并：改前改后的 AI 客户，和同一批编的学生聊到底。 */
/** 小跑：只跑改后，一个任务一场，先看有没有大毛病。null = 全跑 */
const PILOT = ["B|陈先生保险|漏", "B|王女士配置|好"] as string[] | null;
const ROUNDS = 1;
/** 改完再验：只跑改后，每格一场 */
const ARMS = (_round: number) => ["B"];
/** 正式站用同一个账号，别一次占太多 */
const AT_ONCE = 6;

test("只作测量：AI 客户改前改后", async ({ baseURL }) => {
  test.setTimeout(40 * 60_000);
  const teacher = await apiLoginAs(baseURL!, "teacher1");
  const post = async (data: Record<string, unknown>) => {
    const res = await teacher.post("/api/measure-grade", { data, timeout: 15 * 60_000 });
    return res.json().catch(() => ({ error: `HTTP ${res.status()}` })) as Promise<Record<string, unknown>>;
  };
  let line = 0;
  const print = (kind: string, value: unknown) => {
    // 一行太长会被日志截断，切开印；编号用来拼回去
    const text = JSON.stringify(value);
    const id = ++line;
    for (let i = 0; i * 6000 < text.length; i++) console.log(`量|${kind}|${id}|${i}|${text.slice(i * 6000, (i + 1) * 6000)}`);
  };
  const balance = await post({ action: "balance", pilot: PILOT !== null });
  print("余额够", balance);
  if (balance.enough !== true) throw new Error("余额不够或查不到，先不跑");

  // 最能分出好坏的先跑：要交方案的任务、问得细的好学生、会漏要点的学生
  let jobs: Array<{ arm: string; task: string; student: string; round: number }> = [];
  for (let round = 1; round <= ROUNDS; round++)
    for (const students of [["好", "漏"], ["惜字", "跑题"]]) for (const task of ["王女士配置", "小周信用卡", "小林买车", "陈先生保险"])
      for (const student of students) for (const arm of ARMS(round)) jobs.push({ arm, task, student, round });
  if (PILOT) jobs = jobs.filter((j) => PILOT.includes(`${j.arm}|${j.task}|${j.student}`));

  const drafts: Record<string, unknown> = {};
  await Promise.all([...new Set(jobs.filter((j) => j.arm === "C").map((j) => j.task))].map(async (task) => { drafts[task] = await post({ action: "draft", task }); }));
  print("拟的内容", drafts);
  const queue = [...jobs];
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const result = await post({ action: "dialogue", ...job, drafted: drafts[job.task] });
      print("对话", { ...job, ...result });
    }
  }));
  print("花费", await post({ action: "cost" }));
  await teacher.dispose();
});

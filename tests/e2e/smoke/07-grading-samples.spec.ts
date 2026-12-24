import { test } from "@playwright/test";
import { apiLoginAs } from "./_setup";
import { RUBRIC, SIMULATION_SAMPLES, SIMULATION_TASKS, assetsOf } from "../../grading-samples/samples";

/** 只作测量、不合并：评分提示词第 2 条，旧句（旧）和新句（新）在同一次部署里交替批。 */
const ROUNDS = 8;

test("只作测量：第 2 条新旧两句", async ({ baseURL }) => {
  test.setTimeout(20 * 60_000);
  const admin = await apiLoginAs(baseURL!, "admin").catch(() => null);
  if (admin) {
    const body = await (await admin.get("/api/cron/feature-health")).json();
    console.log(`余额检查：${body.data?.functions?.some((f: { key: string }) => f.key === "balance") ? "真的接口问到了" : `没问到 ${JSON.stringify(body.error ?? null)}`}`);
    await admin.dispose();
  } else console.log("余额检查：没有管理员账号，没试");
  const teacher = await apiLoginAs(baseURL!, "teacher1");
  const rubric = RUBRIC.map((item, i) => ({ id: `c${i}`, ...item }));
  for (let round = 1; round <= ROUNDS; round++) {
    await Promise.all(SIMULATION_SAMPLES.flatMap((sample) => {
      const task = SIMULATION_TASKS[sample.task];
      return [false, true].map(async (newCitationLine) => {
        const response = await teacher.post("/api/measure", { timeout: 150_000, data: {
          newCitationLine, taskName: "理财咨询", requirements: task.requirements, scenario: task.scenario, strictnessLevel: task.strictnessLevel, rubric, assets: assetsOf(sample),
          transcript: [{ role: "ai", text: task.openingLine }, ...sample.turns.flatMap(([student, client]) => [{ role: "student", text: student }, { role: "ai", text: client }])],
        } });
        console.log(`引用|${JSON.stringify({ id: sample.id, arm: newCitationLine ? "新" : "旧", round, ...(await response.json().catch(() => ({ error: `HTTP ${response.status()}` }))) })}`);
      });
    }));
  }
  await teacher.dispose();
});

import { test } from "@playwright/test";
import { apiLoginAs } from "./_setup";
import { RUBRIC, SIMULATION_SAMPLES, SIMULATION_TASKS, SUBJECTIVE_SAMPLES, SUBJECTIVE_TASK, assetsOf } from "../../grading-samples/samples";
import { buildSubjectiveGradePrompt } from "@/lib/ai/prompts/subjective-grade";
import { MODEL_CASES } from "../../grading-samples/model-cases";

/** 只作测量、不合并：Pro 和 Flash 放在同一次部署里交替跑同一批编好的作答和材料。 */
const MODELS = { P: "deepseek-v4-pro", F: "deepseek-flash" } as const;
const GRADING_ROUNDS = 10;
const CASE_ROUNDS = 2;
const MIDDLE_ANSWER = "小李每个月能剩 2500 元。我建议他每个月存 1500 元，半年就有 9000 元。先放在余额宝里，剩下的钱平时用。存钱可以应付突发情况。";
const UNSURE_ANSWER = "6000 减 3500 等于 2500，半年能存 15000 元。可以全部存起来买基金，因为基金收益比银行高，半年后就有更多钱了。";

test("只作测量：Pro 和 Flash 对比", async ({ baseURL }) => {
  test.setTimeout(35 * 60_000);
  const teacher = await apiLoginAs(baseURL!, "teacher1");
  const run = async (kind: string, model: string, data: unknown) => {
    const response = await teacher.post("/api/measure", { data: { kind, model, data }, timeout: 150_000 });
    return response.json().catch(() => ({ error: `HTTP ${response.status()}` })) as Promise<Record<string, unknown>>;
  };
  const rubric = RUBRIC.map((item, i) => ({ id: `c${i}`, ...item }));
  const subjectiveRubric = SUBJECTIVE_TASK.rubric.map((item, i) => ({ id: `c${i}`, ...item }));
  const gradings = [
    ...SIMULATION_SAMPLES.map((sample) => {
      const task = SIMULATION_TASKS[sample.task];
      return { id: sample.id, kind: "simulation", data: {
        taskName: "理财咨询", requirements: task.requirements, scenario: task.scenario, strictnessLevel: task.strictnessLevel, rubric, assets: assetsOf(sample),
        transcript: [{ role: "ai", text: task.openingLine }, ...sample.turns.flatMap(([student, client]) => [{ role: "student", text: student }, { role: "ai", text: client }])],
      } };
    }),
    ...[...SUBJECTIVE_SAMPLES.map(({ id, answer }) => [id, answer]), ["主观题-中", MIDDLE_ANSWER], ["主观题-算对但方向错", UNSURE_ANSWER]].map(([id, answer]) => ({
      id, kind: "subjective", data: { rubric: subjectiveRubric, ...buildSubjectiveGradePrompt({ ...SUBJECTIVE_TASK, rubric: subjectiveRubric, studentAnswerText: answer }) },
    })),
  ];
  for (let round = 1; round <= GRADING_ROUNDS; round++) {
    await Promise.all(gradings.flatMap(({ id, kind, data }) => Object.entries(MODELS).map(async ([arm, model]) => {
      const { score, review, retried, ms, attemptErrors, error, feedback } = await run(kind, model, data);
      console.log(`批改|${JSON.stringify({ id, arm, round, score, review, retried, ms, attemptErrors, error, ...(round === 1 ? { feedback } : {}) })}`);
    })));
  }
  for (let round = 1; round <= CASE_ROUNDS; round++) {
    await Promise.all(MODEL_CASES.flatMap(({ id, feature, ...data }) => Object.entries(MODELS).map(async ([arm, model]) => {
      const { output, ms, attemptErrors, error } = await run(feature, model, data);
      console.log(`产出|${JSON.stringify({ id, feature, arm, round, ms, attemptErrors, error, output })}`);
    })));
  }
  await teacher.dispose();
});

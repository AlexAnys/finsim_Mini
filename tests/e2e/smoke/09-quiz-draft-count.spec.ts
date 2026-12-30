import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { apiLoginAs } from "./_setup";

/** 用真 AI 出两次题：老师写了几道、什么题型，就照老师的；只说了一部分的，照旧十道上下、几种题型混着。只在出题的提示词或模型变了时才跑，不然不调 AI。 */
const WATCHED = ["lib/ai/prompts/task-draft-quiz.ts", ":(glob)lib/ai/text-model*"];
const changed = () => execFileSync("git", ["diff", "--name-only", "origin/main...HEAD", "--", ...WATCHED], { encoding: "utf8" }).trim();

test("smoke-09 AI 出题照老师写的数量和题型来", async ({ baseURL }) => {
  if (!changed()) {
    console.log("出题的提示词和模型都没变，不调 AI");
    return;
  }
  const teacher = await apiLoginAs(baseURL!, "teacher1");
  const draft = async (prompt: string): Promise<string[]> => {
    const res = await teacher.post("/api/ai/task-draft/quiz", { data: { courseName: "个人理财", chapterName: "复利与分散投资", prompt }, timeout: 120_000 });
    expect(res.status()).toBe(200);
    const types = (await res.json()).data.questions.map((q: { type: string }) => q.type);
    console.log(`${prompt}：${types.length} 道，${types.join("、")}`);
    return types;
  };
  try {
    expect(await draft("出 3 道单选题")).toEqual(["single_choice", "single_choice", "single_choice"]);
    const usual = await draft("必须包含 2 道判断题，偏重资产配置概念");
    expect(usual.length).toBeGreaterThanOrEqual(8);
    expect(new Set(usual).size).toBeGreaterThan(1);
  } finally {
    await teacher.dispose();
  }
});

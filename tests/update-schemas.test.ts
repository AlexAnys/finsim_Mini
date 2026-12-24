import { expect, it } from "vitest";
import * as schemas from "@/lib/validators/task.schema";

// 「修改」用的校验规则：没传的字段必须还是没传。zod 的 .partial() 不去掉默认值，
// 曾让老师改一处标题，就把「允许练习」「显示正确答案」悄悄改回默认。以后新加 update 开头的规则自动查。
const updates = Object.entries(schemas).filter(([name]) => /^update\w*Schema$/.test(name));
const nothingChanged = [
  {},
  { taskType: "simulation", simulationConfig: {} },
  { taskType: "quiz", quizConfig: {} },
  { taskType: "subjective", subjectiveConfig: {} },
];

it.each(updates)("%s：什么都不改时，不冒出默认值", (_name, schema) => {
  const accepted = nothingChanged.filter((body) => schema.safeParse(body).success);
  expect(accepted.length).toBeGreaterThan(0);
  // 解析出来的不能比传进去的多
  for (const body of accepted) expect(body).toMatchObject(schema.parse(body) as object);
});

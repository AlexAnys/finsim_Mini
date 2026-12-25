import { describe, expect, it } from "vitest";
import { createPublishedTaskWithInstanceSchema, createTaskSchema, updateTaskInstanceSnapshotSchema, updateTaskSchema } from "@/lib/validators/task.schema";
import { taskProblem } from "@/lib/utils/task-problem";
import { draftQuestionPoints } from "@/lib/utils/task-points";

const question = (over: object) => ({ type: "single_choice", prompt: "题干", options: [{ id: "A", text: "甲" }], correctOptionIds: ["A"], points: 1, order: 0, ...over });
const quiz = (over: object = {}, questions: object[] = [question({})]) => ({ taskType: "quiz", taskName: "测验", quizConfig: { mode: "fixed" }, quizQuestions: questions, ...over });
const problem = (task: object) => {
  const parsed = createTaskSchema.safeParse(task);
  if (parsed.success) throw new Error("应当通不过");
  return taskProblem(parsed.error);
};

describe("任务没通过检查时，告诉老师是哪一题、哪里不对", () => {
  it.each([
    [{ points: 6 }, "第 2 题：分值只能是 1 到 5 分，要是整数"],
    [{ points: 0 }, "第 2 题：分值只能是 1 到 5 分，要是整数"],
    [{ prompt: "" }, "第 2 题：题干不能为空"],
    [{ options: [{ id: "A", text: "甲" }, { id: "B", text: "" }] }, "第 2 题：有选项没写内容"],
    [{ difficulty: 9 }, "第 2 题：难度要在 1 到 5 之间"],
    [{ type: "essay" }, "第 2 题：内容不完整"],
  ])("题目 %j", (over, text) => expect(problem(quiz({}, [question({}), question(over)]))).toBe(text));

  it("一次最多说三处，剩下的说还有几处；从新建任务发布时也一样", () => {
    const questions = [1, 2, 3, 4, 5].map(() => question({ points: 9 }));
    expect(problem(quiz({}, questions))).toBe("第 1 题：分值只能是 1 到 5 分，要是整数；第 2 题：分值只能是 1 到 5 分，要是整数；第 3 题：分值只能是 1 到 5 分，要是整数；还有 2 处");
    const parsed = createPublishedTaskWithInstanceSchema.safeParse({ task: quiz({ taskName: "" }), instance: { title: "x", classId: "11111111-1111-4111-8111-111111111111", courseId: "22222222-2222-4222-8222-222222222222", dueAt: "2026-12-24T00:00:00Z" } });
    expect(taskProblem(parsed.error!)).toBe("任务名称不能为空，最多 200 字");
    // 任务名和发布标题是同一栏，太长时只说一遍
    const long = createPublishedTaskWithInstanceSchema.safeParse({ task: quiz({ taskName: "长".repeat(201) }), instance: { title: "长".repeat(201), classId: "11111111-1111-4111-8111-111111111111", courseId: "22222222-2222-4222-8222-222222222222", dueAt: "2026-12-24T00:00:00Z" } });
    expect(taskProblem(long.error!)).toBe("任务名称不能为空，最多 200 字");
  });

  it("评分标准、时间限制和认不出来的，也不冒英文", () => {
    expect(problem(quiz({ scoringCriteria: [{ name: "", maxPoints: 0, order: 0 }] }))).toBe("第 1 条评分标准：名称不能为空，最多 200 字；第 1 条评分标准：分值至少 1 分，要是整数");
    expect(problem(quiz({ quizConfig: { mode: "fixed", timeLimitMinutes: 0 } }))).toBe("时间限制至少 1 分钟，要是整数");
    expect(problem(quiz({ quizConfig: { mode: "adaptive", startDifficulty: 6, maxQuestions: 0, difficultyStep: 0 } }))).toBe("出题数至少 1 题，要是整数；起始难度要在 1 到 5 之间；难度步长至少 1，要是整数");
    expect(problem({ ...quiz(), taskType: "oops" })).toBe("有内容没填对，请检查后再试");
    expect(problem({ ...quiz({ taskName: "" }), taskType: "oops" })).toBe("任务名称不能为空，最多 200 字；有内容没填对，请检查后再试");
  });
});

// 导入识别一直给 1 到 5 分，任务页以前只收到 3 分：老师只改别的题的错字，整份都存不了
describe("一题 4、5 分的测验", () => {
  const quizQuestions = [question({ points: 4 }), question({ points: 5, order: 1 })];
  it.each([
    ["草稿", (questions: object[]) => updateTaskSchema.safeParse({ quizQuestions: questions })],
    ["已经发给班里的", (questions: object[]) => updateTaskInstanceSnapshotSchema.safeParse({ taskType: "quiz", quizQuestions: questions })],
  ])("%s：能存，分值不变；超过 5 分的说清是第几题", (_, save) => {
    expect(save(quizQuestions).data).toMatchObject({ quizQuestions: [{ points: 4 }, { points: 5 }] });
    expect(taskProblem(save([quizQuestions[0], question({ points: 12, order: 1 })]).error!)).toBe("第 2 题：分值只能是 1 到 5 分，要是整数");
  });

  it("按材料出的题进新建向导：5 分还是 5 分，范围外的收进来", () => {
    expect([5, 3, 100, 0, undefined].map(draftQuestionPoints)).toEqual([5, 3, 5, 1, 1]);
  });
});

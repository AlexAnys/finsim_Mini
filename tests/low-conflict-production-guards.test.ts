import { describe, expect, it } from "vitest";
import { assertTaskReadyForPublish } from "@/lib/services/task-instance.service";

describe("task publish config guards", () => {
  it("blocks quiz publish when config or questions are missing", () => {
    expect(() =>
      assertTaskReadyForPublish({
        taskType: "quiz",
        quizConfig: null,
        quizQuestions: [],
      }),
    ).toThrow("TASK_CONFIG_INCOMPLETE");

    expect(() =>
      assertTaskReadyForPublish({
        taskType: "quiz",
        quizConfig: { mode: "fixed" },
        quizQuestions: [],
      }),
    ).toThrow("TASK_CONFIG_INCOMPLETE");
  });

  it("blocks subjective and simulation publish when required config is missing", () => {
    expect(() =>
      assertTaskReadyForPublish({
        taskType: "subjective",
        subjectiveConfig: { prompt: " " },
      }),
    ).toThrow("TASK_CONFIG_INCOMPLETE");

    expect(() =>
      assertTaskReadyForPublish({
        taskType: "simulation",
        simulationConfig: null,
      }),
    ).toThrow("TASK_CONFIG_INCOMPLETE");
  });

  it("allows complete quiz, subjective, and simulation tasks", () => {
    expect(() =>
      assertTaskReadyForPublish({
        taskType: "quiz",
        quizConfig: { mode: "fixed" },
        quizQuestions: [{ id: "q1" }],
      }),
    ).not.toThrow();

    expect(() =>
      assertTaskReadyForPublish({
        taskType: "subjective",
        subjectiveConfig: { prompt: "请分析案例。" },
        scoringCriteria: [{ id: "r1", name: "分析质量", maxPoints: 10 }],
      }),
    ).not.toThrow();

    expect(() =>
      assertTaskReadyForPublish({
        taskType: "simulation",
        simulationConfig: { scenario: "客户咨询" },
        scoringCriteria: [{ id: "r1", name: "沟通质量", maxPoints: 10 }],
      }),
    ).not.toThrow();
  });
});

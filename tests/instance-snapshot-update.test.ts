import { describe, it, expect } from "vitest";
import {
  updateTaskInstanceSnapshotSchema,
  updateInstanceSnapshotSimulationSchema,
  updateInstanceSnapshotQuizSchema,
  updateInstanceSnapshotSubjectiveSchema,
} from "@/lib/validators/task.schema";

/**
 * Unit A1 r1a · 教师编辑 instance.taskSnapshot
 * Zod schema 三态 discriminated union 校验；真正保存的行为在 task-instance-snapshot.service.test.ts
 */

describe("Unit A1 r1a · Zod schema discriminated union", () => {
  it("simulation taskType 合法 patch（仅 simulationConfig 部分字段）", () => {
    const r = updateTaskInstanceSnapshotSchema.safeParse({
      taskType: "simulation",
      simulationConfig: {
        scenario: "新场景描述",
        openingLine: "你好，我们开始吧",
      },
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.taskType).toBe("simulation");
  });

  it("任务要求、评分标准的描述可以清空；资产分组、作答卡和新教学模式发布以后不收", () => {
    const scoringCriteria = [{ id: "r1", name: "标准 1", description: null, maxPoints: 40, order: 0 }];
    expect(updateTaskInstanceSnapshotSchema.parse({
      taskType: "simulation",
      requirements: null,
      scoringCriteria,
      simulationConfig: { scenario: "场景", studentCard: null, teachingPlan: null },
      allocationSections: [{ label: "投资组合", order: 0, items: [{ label: "现金", order: 0 }] }],
    })).toEqual({ taskType: "simulation", requirements: null, scoringCriteria, simulationConfig: { scenario: "场景" } });
  });

  it("quiz taskType + quizConfig + quizQuestions 合法", () => {
    const r = updateTaskInstanceSnapshotSchema.safeParse({
      taskType: "quiz",
      quizConfig: { mode: "fixed", timeLimitMinutes: 30 },
      quizQuestions: [
        {
          type: "single_choice",
          prompt: "1+1=?",
          options: [
            { id: "a", text: "2" },
            { id: "b", text: "3" },
          ],
          correctOptionIds: ["a"],
          points: 1,
          order: 0,
        },
      ],
    });
    expect(r.success).toBe(true);
  });

  it("subjective taskType + subjectiveConfig 合法（partial）", () => {
    const r = updateTaskInstanceSnapshotSchema.safeParse({
      taskType: "subjective",
      subjectiveConfig: {
        prompt: "请分析本案例的财务风险",
        strictnessLevel: "STRICT",
      },
    });
    expect(r.success).toBe(true);
  });

  it("非法 taskType 被拒", () => {
    const r = updateTaskInstanceSnapshotSchema.safeParse({
      taskType: "unknown",
      simulationConfig: { scenario: "x", openingLine: "y" },
    });
    expect(r.success).toBe(false);
  });

  it("simulation patch 含 quiz 专属字段被忽略（discriminated union 严格性）", () => {
    const r = updateInstanceSnapshotSimulationSchema.safeParse({
      taskType: "simulation",
      quizConfig: { mode: "fixed" },
    });
    // simulation schema 不含 quizConfig 字段 → strict 模式下应通过（不报错但忽略多余键）
    // discriminatedUnion 默认非 strict，多余字段 silently 接受
    expect(r.success).toBe(true);
  });

  it("scoringCriteria 数组里的 maxPoints 必须 >= 1", () => {
    const r = updateInstanceSnapshotQuizSchema.safeParse({
      taskType: "quiz",
      scoringCriteria: [{ name: "x", maxPoints: 0, order: 0 }],
    });
    expect(r.success).toBe(false);
  });

  it("subjectiveConfig.prompt 空字符串被拒（继承自 subjectiveConfigSchema.prompt.min(1)）", () => {
    // 注意：partial() 让所有字段 optional，但若提供 prompt 仍校验 min(1)
    const r = updateInstanceSnapshotSubjectiveSchema.safeParse({
      taskType: "subjective",
      subjectiveConfig: { prompt: "" },
    });
    expect(r.success).toBe(false);
  });
});

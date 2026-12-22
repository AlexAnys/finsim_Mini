import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SubmissionStatus } from "@prisma/client";
import { PROGRESS_GROUPS, progressGroupOf } from "@/components/instance-detail/progress-groups";
import { normalizeSubmission } from "@/components/instance-detail/submissions-utils";
import { gradingStateRows, type SeedTask } from "@/prisma/seed-grading-states";

const now = new Date("2026-12-22T04:00:00Z");
const task: SeedTask = { scoringCriteria: [{ id: "a", maxPoints: 60 }, { id: "b", maxPoints: 40 }], quizQuestions: [1, 2, 3, 4].map((n) => ({ id: `q${n}`, points: 2 })) };
const rows = gradingStateRows({ subjective: task, simulation: task, quiz: task }, now);
const live = rows.filter((r) => !r.row.deletedAt);

describe("种子里有批改的每个状态", () => {
  it("每种处理状态、老师页的每个分组，加上撤回、迟交、删除都有", () => {
    expect(new Set(rows.map((r) => r.row.status))).toEqual(new Set(Object.values(SubmissionStatus)));
    const groups = live.map(({ row, taskType, evaluation }) => progressGroupOf(normalizeSubmission({
      id: "s", status: row.status, score: row.score, maxScore: row.maxScore, submittedAt: "", gradedAt: null, taskType, student: { id: "u", name: "" },
      releasedAt: row.releasedAt ? "2026-12-22" : null, reviewReason: row.reviewReason, [`${taskType}Submission`]: { evaluation },
    } as never)));
    expect(new Set(groups)).toEqual(new Set(PROGRESS_GROUPS.map((g) => g.key)));
    expect(rows.some((r) => r.row.releaseSuppressedAt && !r.row.releasedAt)).toBe(true);
    expect(rows.some((r) => (r.evaluation as { latePenalty?: unknown })?.latePenalty)).toBe(true);
    expect(rows.some((r) => r.row.deletedAt)).toBe(true);
  });

  it("得分和评估对得上，没出分的不带公布时间", () => {
    for (const { row, evaluation } of rows) {
      if (row.status === "graded" && !row.reviewReason) expect([row.score, row.maxScore]).toEqual([evaluation?.totalScore, evaluation?.maxScore]);
      else expect(row.releasedAt ?? null).toBeNull();
    }
  });

  it("测验的作答和逐题批改结果对得上，重新批改分数不变", () => {
    const quizzes = rows.filter((r) => r.taskType === "quiz");
    expect(quizzes.every((r) => r.answers?.length === 4)).toBe(true);
    for (const { answers, evaluation } of quizzes.filter((r) => r.row.status === "graded")) {
      const { quizBreakdown } = evaluation as unknown as { quizBreakdown: Array<{ questionId: string; correct: boolean }> };
      expect(answers).toEqual(quizBreakdown.map((q) => ({ questionId: q.questionId, selectedOptionIds: [q.correct ? "B" : "A"] })));
    }
  });

  it("自测说明里的一览表和种子一致", () => {
    const skill = readFileSync(".claude/skills/verify/SKILL.md", "utf8");
    for (const { state } of rows) expect(skill).toContain(state);
  });
});

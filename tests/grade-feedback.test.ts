import { describe, it, expect } from "vitest";
import { applyGradeChecks, buildGradeFeedback, gradeTrendDelta, isGradeReleased, locateEvidence, maskUncheckedRow, refreshGradeRow } from "@/lib/utils/grade-feedback";
import { buildByTypeStats, buildHeaderStats, buildTabCounts, buildTrendMap, type GradeRow } from "@/lib/utils/grades-transforms";

// GRADE-A 手机成绩抽屉首屏的数据：只用已下发的真实批改结果；没公布的不带分数、评语、证据；没核对过的原话不显示、不猜出处。

const transcript: NonNullable<GradeRow["transcript"]> = [
  { role: "ai", text: "我有一笔存款，想先了解风险。", timestamp: "2026-12-16T01:10:00.000Z" },
  { role: "student", text: "您好，先了解一下您的收入情况。", timestamp: "2026-12-16T01:11:00.000Z" },
  { role: "ai", text: "每月一万左右。", timestamp: "2026-12-16T01:12:00.000Z" },
  { role: "student", text: "建议先留出 六个月 生活费作为应急资金。", timestamp: "2026-12-16T01:18:00.000Z" },
];

function row(partial: Partial<GradeRow> = {}): GradeRow {
  return {
    id: "s1",
    taskId: "t1",
    taskInstanceId: "ti1",
    taskType: "simulation",
    status: "graded",
    score: 78,
    maxScore: 100,
    evaluation: {
      feedback: "整体思路清楚，风险解释还可以更具体。",
      rubricBreakdown: [
        { criterionId: "c1", score: 28, maxScore: 30, comment: "需求了解充分" },
        {
          criterionId: "c2",
          score: 20,
          maxScore: 30,
          comment: "风险与期限讲得不够具体",
          evidence: [
            { studentText: "建议先留出六个月生活费作为应急资金。", comment: "只给了结论，没解释为什么是六个月" },
            { studentText: "这句是编的", unverified: true },
          ],
        },
        { criterionId: "c3", score: 30, maxScore: 40 },
      ],
    },
    submittedAt: "2026-12-16T01:20:00.000Z",
    gradedAt: "2026-12-16T01:23:00.000Z",
    releasedAt: "2026-12-16T02:00:00.000Z",
    analysisStatus: "released",
    taskName: "家庭资产配置",
    instanceTitle: "家庭资产配置（第 4 周）",
    courseName: "个人理财",
    courseId: "co1",
    scoringCriteria: [
      { id: "c1", name: "需求了解", maxPoints: 30 },
      { id: "c2", name: "风险解释", maxPoints: 30 },
      { id: "c3", name: "方案合理性", maxPoints: 40 },
    ],
    transcript,
    ...partial,
  };
}

describe("buildGradeFeedback", () => {
  it("puts the weakest dimension first with its verified evidence, located in the dialogue", () => {
    const view = buildGradeFeedback(row());
    if (!view.released) throw new Error("expected released");
    expect(view.score).toBe(78);
    expect(view.percent).toBe(78);
    expect(view.feedback).toContain("整体思路清楚");
    expect(view.priority?.name).toBe("风险解释");
    expect(view.priority?.evidence).toEqual([
      {
        source: "",
        text: "建议先留出六个月生活费作为应急资金。",
        comment: "只给了结论，没解释为什么是六个月",
        turn: 2,
        at: "2026-12-16T01:18:00.000Z",
      },
    ]);
    expect(view.others.map((d) => d.name)).toEqual(["需求了解", "方案合理性"]);
    expect(view.messageCount).toBe(4);
    expect(view.hasTranscript).toBe(true);
  });

  it("does not guess where a quote came from when it is not in the dialogue", () => {
    const evaluation = row().evaluation as { rubricBreakdown: Array<Record<string, unknown>> };
    evaluation.rubricBreakdown[1].evidence = [{ studentText: "对话里没有这句", sourceId: "T3", role: "student" }];
    const view = buildGradeFeedback(row({ evaluation }));
    if (!view.released) throw new Error("expected released");
    expect(view.priority?.evidence?.[0]).toMatchObject({ turn: null, at: null, source: "T3 学生" });
    expect(locateEvidence(transcript, "对话里没有这句")).toBeNull();
    expect(locateEvidence(null, "任何")).toBeNull();
  });

  it("shows no evidence when the grading gave none or none of it was verified", () => {
    const view = buildGradeFeedback(row({ evaluation: { rubricBreakdown: [{ criterionId: "c1", score: 10, maxScore: 30, evidence: [{ studentText: "x", unverified: true }] }] } }));
    if (!view.released) throw new Error("expected released");
    expect(view.priority?.evidence).toEqual([]);
    expect(view.feedback).toBeNull();
  });

  it("has no priority item when every dimension is at full marks", () => {
    const view = buildGradeFeedback(row({ evaluation: { rubricBreakdown: [{ criterionId: "c1", score: 30, maxScore: 30 }] } }));
    if (!view.released) throw new Error("expected released");
    expect(view.priority).toBeNull();
    expect(view.others).toHaveLength(1);
  });

  it("returns only a state for a grade that is not released, never its score, comment or evidence", () => {
    for (const [partial, state] of [
      [{ analysisStatus: "analyzed_unreleased" as const }, "waiting_release"],
      [{ analysisStatus: "pending" as const, status: "grading" }, "grading"],
      [{ analysisStatus: "pending" as const, status: "failed" }, "grading"], // 批改失败不告诉学生
      [{ analysisStatus: "released" as const, score: null }, "grading"],
    ] as const) {
      const r = row(partial);
      expect(isGradeReleased(r)).toBe(false);
      const view = buildGradeFeedback(r);
      expect(view).toEqual({ released: false, state });
      const text = JSON.stringify(view);
      expect(text).not.toContain("整体思路清楚");
      expect(text).not.toContain("应急资金");
      expect(text).not.toContain("78");
    }
  });

  it("counts no dialogue for other task types", () => {
    const view = buildGradeFeedback(row({ taskType: "subjective", transcript: null }));
    if (!view.released) throw new Error("expected released");
    expect(view.messageCount).toBe(0);
    expect(view.hasTranscript).toBe(false);
  });
});

describe("gradeTrendDelta（列表和抽屉同一口径）", () => {
  const trendMap = { s1: 6, s2: -4 };
  it("shows the change only for a released grade with a score and an evaluation", () => {
    expect(gradeTrendDelta(row(), trendMap)).toBe(6);
    expect(gradeTrendDelta(row({ evaluation: null }), trendMap)).toBeNull();
    expect(gradeTrendDelta(row({ score: null }), trendMap)).toBeNull();
    expect(gradeTrendDelta(row({ analysisStatus: "analyzed_unreleased" }), trendMap)).toBeNull();
    expect(gradeTrendDelta(row({ id: "s3" }), trendMap)).toBeNull();
  });
});

describe("refreshGradeRow（打开抽屉时核对到的最新状态）", () => {
  const base = row({ courseName: "个人理财规划", courseId: "c-1", instanceTitle: "第三周作业", taskName: "应急资金" });
  it("clears the score and evaluation once the teacher has withdrawn the grade, keeping the course and title", () => {
    const fresh = {
      id: "s1", taskId: "t1", taskInstanceId: "ti1", taskType: "simulation", status: "graded",
      score: null, maxScore: null, submittedAt: base.submittedAt, gradedAt: base.gradedAt, releasedAt: null,
      analysisStatus: "analyzed_unreleased" as const,
      simulationSubmission: { evaluation: null },
      task: { taskName: "快照里的旧名字" },
    };
    const next = refreshGradeRow(base, fresh);
    expect(next).toMatchObject({ score: null, maxScore: null, evaluation: null, releasedAt: null, analysisStatus: "analyzed_unreleased" });
    expect(next).toMatchObject({ courseName: "个人理财规划", courseId: "c-1", instanceTitle: "第三周作业", taskName: "应急资金" });
    expect(isGradeReleased(next)).toBe(false);
    expect(buildGradeFeedback(next)).toEqual({ released: false, state: "waiting_release" });
  });

  it("takes a re-graded score and evaluation from the latest state", () => {
    const fresh = {
      id: "s1", taskId: "t1", taskInstanceId: "ti1", taskType: "simulation", status: "graded",
      score: "64", maxScore: "100", submittedAt: base.submittedAt, gradedAt: "2026-12-19T08:00:00.000Z", releasedAt: "2026-12-19T08:01:00.000Z",
      analysisStatus: "released" as const,
      simulationSubmission: { evaluation: { feedback: "复评后的评语" } },
    };
    const next = refreshGradeRow(base, fresh);
    expect(next).toMatchObject({ score: 64, maxScore: 100, evaluation: { feedback: "复评后的评语" }, gradedAt: "2026-12-19T08:00:00.000Z" });
  });

  it("ignores a response for another submission", () => {
    expect(refreshGradeRow(base, { id: "other", taskId: "t", taskInstanceId: "ti", taskType: "quiz", status: "graded", score: 1, maxScore: 2, submittedAt: base.submittedAt, gradedAt: null })).toBe(base);
  });
});

describe("applyGradeChecks（核对中或没核对成的那一份，列表、桌面详情、摘要都按待核实处理）", () => {
  const older = row({ id: "s0", score: 71, submittedAt: "2026-12-15T01:20:00.000Z" });
  const current = row({ id: "s1", score: 78, submittedAt: "2026-12-16T01:20:00.000Z" });
  const later = row({ id: "s2", score: 84, submittedAt: "2026-12-17T01:20:00.000Z" });
  const rows = [later, current, older];

  it("drops the score, evaluation and times of a grade being checked, keeping course, title and the student's own dialogue", () => {
    const masked = maskUncheckedRow(current);
    expect(masked).toMatchObject({ score: null, evaluation: null, gradedAt: null, releasedAt: null, analysisStatus: "pending" });
    expect(masked).toMatchObject({ courseName: current.courseName, instanceTitle: current.instanceTitle, taskName: current.taskName, transcript: current.transcript });
    expect(isGradeReleased(masked)).toBe(false);
    expect(buildGradeFeedback(masked)).toEqual({ released: false, state: "grading" });
  });

  it("keeps the old grade out of the averages, the by-type summary and the trend, and out of the next grade's comparison", () => {
    for (const state of ["checking", "failed"] as const) {
      const shown = applyGradeChecks(rows, { s1: state });
      expect(shown.find((r) => r.id === "s1")).toMatchObject({ score: null, evaluation: null });
      expect(buildHeaderStats(shown)).toMatchObject({ totalCount: 3, releasedCount: 2, avgPercent: 78 });
      const sim = buildByTypeStats(shown).find((b) => b.type === "simulation");
      expect(sim).toMatchObject({ releasedCount: 2, recentPercents: [71, 84] });
      const trend = buildTrendMap(shown);
      expect(trend.s1).toBeNull();
      // 84 和 71 比（+13），不和待核实的 78 比（+6）：否则从变化量能反推出旧分数
      expect(trend.s2).toBe(13);
      // 筛选标签的条数不变，行还在原来的位置
      expect(buildTabCounts(shown)).toEqual(buildTabCounts(rows));
      expect(shown.map((r) => r.id)).toEqual(["s2", "s1", "s0"]);
    }
  });

  it("returns the very same rows when nothing is waiting to be checked, and once the check settles the real state is shown again", () => {
    expect(applyGradeChecks(rows, {})).toBe(rows);
    expect(buildTrendMap(applyGradeChecks(rows, {})).s2).toBe(6);
    expect(applyGradeChecks(rows, { other: "failed" })).toEqual(rows);
  });
});

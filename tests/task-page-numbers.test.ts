import { describe, expect, it } from "vitest";
import { gradesCsv } from "@/components/instance-detail/grades-csv";
import { buildFunnel, overviewStats } from "@/components/instance-detail/overview-utils";
import type { RawSubmission } from "@/components/instance-detail/submissions-utils";
import { alignEvaluation, dimensionAverage, instanceCriteria, retiredCriteria } from "@/lib/utils/task-frozen-criteria";
import { buildClassPerformance, buildCourseClassPerformance, buildKpiSummary } from "@/lib/utils/teacher-dashboard-transforms";

const row = (studentId: string, status: string, over: object = {}) =>
  ({ studentId, status, score: status === "graded" ? 80 : null, maxScore: 100, reviewReason: null, analysisStatus: "submitted", ...over });
const members = (...ids: string[]) => ids.map((id) => ({ id }));

describe("任务页顶部的数按人算", () => {
  it("两个人交了三次，再加一个交完就离开班级的，到交率也不会超过 100%", () => {
    const stats = overviewStats([row("a", "graded"), row("a", "graded"), row("b", "grading"), row("left", "graded")], members("a", "b"));
    expect(stats).toMatchObject({ assigned: 2, submitted: 2, grading: 1, graded: 1, needTeacher: 0 });
    expect(buildFunnel(stats).find((f) => f.key === "submitted")!.sub).toBe("100% 到交率");
  });

  it("批改失败、需复核的不算已出分，也说得出还有几个人", () => {
    const stats = overviewStats([row("a", "failed"), row("b", "failed"), row("b", "graded"), row("c", "graded", { score: null, reviewReason: "核对不上" })], members("a", "b", "c", "d"));
    expect(stats).toMatchObject({ submitted: 3, graded: 1, grading: 0, needTeacher: 2 });
    expect(buildFunnel(stats).find((f) => f.key === "grading")!.sub).toContain("2 人还没出分");
  });

  it("「需要你处理」按份数算：批过一次又重交的、失败的、需复核的都在", () => {
    const { work } = overviewStats([
      row("a", "submitted"), row("a", "graded"), row("b", "failed"), row("c", "graded", { score: null, reviewReason: "核对不上" }),
      row("d", "graded", { reviewReason: "核对不上", analysisStatus: "released" }),
    ], members("a", "b", "c", "d"));
    expect(work).toEqual({ failed: 1, review: 1, withdrawn: 0, running: 1 });
  });

  it("撤销了批改的等老师重新评分，不写成 AI 还在批改", () => {
    const stats = overviewStats([row("a", "submitted", { gradeWithdrawn: true }), row("b", "submitted")], members("a", "b"));
    expect(stats).toMatchObject({ graded: 0, grading: 1, needTeacher: 1, work: { withdrawn: 1, running: 1 } });
    expect(buildFunnel(stats).find((f) => f.key === "grading")!.sub).toContain("1 人还没出分，要你处理");
  });

  it("不知道名单时不编应交人数", () => {
    expect(overviewStats([row("a", "graded")], null)).toMatchObject({ assigned: null, submitted: 1, graded: 1 });
  });
});

describe("导出成绩", () => {
  const sub = (over: Partial<RawSubmission> & { name?: string }): RawSubmission => ({
    id: "s", status: "graded", score: 80, maxScore: 100, submittedAt: "2026-12-20T02:00:00Z", gradedAt: "2026-12-20T03:00:00Z",
    student: { id: over.name ?? "a", name: over.name ?? "小林" }, ...over,
  });
  const lines = (csv: string) => csv.replace("\uFEFF", "").split("\r\n");

  it("批改失败的分数写「-」，不写成 0 分", () => {
    const [, failed] = lines(gradesCsv([sub({ status: "failed", score: 0, maxScore: 100 })], null));
    expect(failed.split(",").slice(0, 4)).toEqual(["小林", "批改失败", "-", "-"]);
  });

  it("没交的也列出来；不知道该谁交时不列", () => {
    const members = [{ id: "小林", name: "小林" }, { id: "b", name: "小周" }];
    expect(lines(gradesCsv([sub({ name: "小林" })], members)).at(-1)).toBe("小周,未提交,-,-,-,-,-");
    expect(lines(gradesCsv([sub({ name: "小林" })], null))).toHaveLength(2);
  });

  it("还在批的不写成需复核；交过几次的标出哪份计入均分", () => {
    const rows = lines(gradesCsv([
      sub({ id: "new", status: "grading", score: null, reviewReason: "核对不上", submittedAt: "2026-12-22T02:00:00Z" }),
      sub({ id: "second", score: 90, submittedAt: "2026-12-21T02:00:00Z" }), sub({ id: "first", score: 60 }),
    ], null)).slice(1).map((line) => [line.split(",")[1], line.split(",").at(-1)]);
    expect(rows).toEqual([["批改中", "否"], ["已批改", "是"], ["已批改", "否"]]);
  });

  it("名字里有逗号不会串列，也不会被 Excel 当公式执行", () => {
    const [, comma, formula] = lines(gradesCsv([sub({ name: '王,"小"明' }), sub({ name: "=1+1" })], null));
    expect(comma.startsWith('"王,""小""明",已批改,80,100,')).toBe(true);
    expect(formula.startsWith("'=1+1,")).toBe(true);
  });
});

describe("评分维度以发布时的为准", () => {
  const frozen = [{ id: "c1", name: "沟通", maxPoints: 20 }];

  it("老师改过任务后，维度得分不会变成 0", () => {
    const criteria = instanceCriteria({ taskSnapshot: { taskName: "t", scoringCriteria: frozen }, task: { scoringCriteria: [{ id: "new", name: "沟通", maxPoints: 20 }] } });
    expect(criteria.map((c) => c.id)).toEqual(["c1"]);
    expect(instanceCriteria({ taskSnapshot: null, task: { scoringCriteria: frozen } })).toEqual(frozen);
  });

  it("编号变过的旧批改按名字对上，删掉的维度不硬套", () => {
    const evaluation = { totalScore: 15, rubricBreakdown: [{ criterionId: "old", score: 15 }, { criterionId: "gone", score: 3 }] };
    const snapshot = { scoringCriteria: [{ id: "old", name: "沟通" }, { id: "gone", name: "已删掉的" }] };
    expect(alignEvaluation(evaluation, snapshot, frozen)).toEqual({
      totalScore: 15, rubricBreakdown: [{ criterionId: "c1", score: 15 }, { criterionId: "gone", score: 3 }],
    });
    expect(alignEvaluation(null, snapshot, frozen)).toBeNull();
  });

  it("有两项同名时分不清，不硬对", () => {
    const twins = [{ id: "c1", name: "沟通", maxPoints: 20 }, { id: "c2", name: "沟通", maxPoints: 10 }];
    const evaluation = { rubricBreakdown: [{ criterionId: "old", score: 15 }] };
    expect(alignEvaluation(evaluation, { scoringCriteria: [{ id: "old", name: "沟通" }] }, twins)).toEqual(evaluation);
  });

  it("老师把满分从 20 改成 10：旧成绩先折成得分率再平均，不会出现 17/10", () => {
    expect(dimensionAverage([{ score: 18, maxScore: 20 }, { score: 16, maxScore: 20 }], 10)).toBe(8.5);
    expect(dimensionAverage([{ score: 18, maxScore: 20 }, { score: 16, maxScore: 20 }], 20)).toBe(17);
    expect(dimensionAverage([], 10)).toBeNull();
    // 负分、超过满分的无效，和总成绩同一个规矩
    expect(dimensionAverage([{ score: 18, maxScore: 20 }, { score: 25, maxScore: 20 }, { score: -1, maxScore: 20 }], 10)).toBe(9);
    expect(dimensionAverage([{ score: 25, maxScore: 20 }], 10)).toBeNull();
  });

  it("删掉的维度写名字，不写编号", () => {
    expect(retiredCriteria([{ scoringCriteria: [{ id: "gone", name: "礼仪", maxPoints: 5 }, ...frozen] }, null], frozen).map((c) => c.name)).toEqual(["礼仪（已去掉的维度）"]);
  });
});

it("首页「较上周」不把批改失败当成 0 分", () => {
  const now = new Date("2026-12-23T04:00:00Z");
  const graded = (gradedAt: string, score: number, status = "graded") => ({ status, score, maxScore: 100, gradedAt, submittedAt: gradedAt });
  const kpi = buildKpiSummary({
    courses: [], taskInstances: [], statsPendingCount: 0, now,
    periodSubmissions: [graded("2026-12-22T04:00:00Z", 80), graded("2026-12-22T05:00:00Z", 0, "failed"), graded("2026-12-16T04:00:00Z", 70)],
  });
  expect(kpi.avgScoreDelta).toBe(10);
});

it("全班均分是 0 的任务也算进均分：首页总均分和班级均分用同一个算法", () => {
  const task = (id: string, avgScore: number) => ({ id, status: "published", courseId: "co", course: { id: "co" }, class: { id: "k", name: "一班", _count: { students: 2 } }, analytics: { avgScore } });
  const taskInstances = [task("t1", 0), task("t2", 80)] as never;
  expect(buildKpiSummary({ courses: [], taskInstances, statsPendingCount: 0, periodSubmissions: [] }).avgScore).toBe(40);
  expect(buildClassPerformance(taskInstances).map((c) => c.avgScore)).toEqual([40]);
  expect(buildCourseClassPerformance(taskInstances, "co").map((c) => c.avgScore)).toEqual([40]);
});

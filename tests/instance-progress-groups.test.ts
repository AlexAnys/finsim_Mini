import { describe, it, expect } from "vitest";
import {
  RELEASE_BATCH_LIMIT,
  buildReleasePlan,
  describeOpenWork,
  describeUngradeEffect,
  groupSubmissions,
  isGradableNow,
  isReleasable,
  progressGroupOf,
  summarizeProgress,
} from "@/components/instance-detail/progress-groups";
import type { NormalizedSubmission } from "@/components/instance-detail/submissions-utils";

function row(overrides: Partial<NormalizedSubmission>): NormalizedSubmission {
  return {
    id: "s",
    studentId: `u-${overrides.id ?? "s"}`,
    studentName: `学生${overrides.id ?? "s"}`,
    status: "graded",
    score: 80,
    maxScore: 100,
    aiScore: 80,
    submittedAt: "2026-12-19T10:00:00Z",
    gradedAt: "2026-12-19T10:30:00Z",
    durationSeconds: 600,
    taskType: "simulation",
    evaluation: null,
    attachments: [],
    releasedAt: null,
    analysisStatus: "analyzed_unreleased",
    reviewReason: null,
    ...overrides,
  };
}

// 验收用的 8 份：未出分 3（排队、AI 批改中、批改失败）、需复核 1、可公布 2、已公布 2
const eight = [
  row({ id: "q", status: "submitted", score: null, aiScore: null, gradedAt: null, analysisStatus: "pending" }),
  row({ id: "g", status: "grading", score: null, aiScore: null, gradedAt: null, analysisStatus: "pending" }),
  row({ id: "f", status: "failed", score: null, aiScore: null, gradedAt: null, analysisStatus: "pending" }),
  row({ id: "r", score: null, aiScore: 72, reviewReason: "对话记录和系统记录对不上" }),
  row({ id: "p1", score: 86 }),
  row({ id: "p2", score: 64 }),
  row({ id: "d1", analysisStatus: "released", releasedAt: "2026-12-19T11:00:00Z" }),
  row({ id: "d2", analysisStatus: "released", releasedAt: "2026-12-19T11:00:00Z" }),
];

describe("progressGroupOf / groupSubmissions", () => {
  it("splits the eight acceptance submissions 3 / 1 / 2 / 2", () => {
    const g = groupSubmissions(eight);
    expect(g.unscored.map((r) => r.id)).toEqual(["q", "g", "f"]);
    expect(g.review.map((r) => r.id)).toEqual(["r"]);
    expect(g.releasable.map((r) => r.id)).toEqual(["p1", "p2"]);
    expect(g.released.map((r) => r.id)).toEqual(["d1", "d2"]);
  });

  it("keeps a submission that still needs review out of 可公布 even after it is graded", () => {
    expect(progressGroupOf({ status: "graded", analysisStatus: "analyzed_unreleased", reviewReason: "引用对不上" })).toBe("review");
    expect(isReleasable({ status: "graded", analysisStatus: "analyzed_unreleased", reviewReason: "引用对不上" })).toBe(false);
  });

  it("puts a submission with a review reason that is not graded yet in 未出分", () => {
    expect(progressGroupOf({ status: "submitted", analysisStatus: "pending", reviewReason: "对不上" })).toBe("unscored");
  });

  it("does not offer manual grading for work the AI is already grading", () => {
    expect(isGradableNow({ status: "grading" })).toBe(false);
    expect(isGradableNow({ status: "submitted" })).toBe(true);
    expect(isGradableNow({ status: "failed" })).toBe(true);
  });
});

describe("buildReleasePlan", () => {
  it("releases exactly the releasable submissions it is given", () => {
    const plan = buildReleasePlan(eight);
    expect(plan.ids).toEqual(["p1", "p2"]);
    expect(plan.students.map((s) => s.name)).toEqual(["学生p1", "学生p2"]);
    expect(plan.batches).toEqual([["p1", "p2"]]);
  });

  it("never includes review, unscored, released or duplicated rows", () => {
    const plan = buildReleasePlan([...eight, eight[4]]);
    expect(plan.ids).not.toContain("r");
    expect(plan.ids).not.toContain("q");
    expect(plan.ids).not.toContain("d1");
    expect(plan.ids).toEqual(["p1", "p2"]);
  });

  it("only covers the rows currently shown (a search keeps the others out)", () => {
    const shown = eight.filter((r) => r.studentName.includes("p2"));
    expect(buildReleasePlan(shown).ids).toEqual(["p2"]);
  });

  it("counts a student with two releasable attempts once in the name list", () => {
    const plan = buildReleasePlan([row({ id: "a1", studentId: "u-a", studentName: "甲" }), row({ id: "a2", studentId: "u-a", studentName: "甲" })]);
    expect(plan.ids).toEqual(["a1", "a2"]);
    expect(plan.students).toEqual([{ id: "u-a", name: "甲" }]);
  });

  it("splits into batches the release endpoint accepts", () => {
    const many = Array.from({ length: RELEASE_BATCH_LIMIT + 3 }, (_, i) => row({ id: `m${i}` }));
    const plan = buildReleasePlan(many);
    expect(plan.batches.map((b) => b.length)).toEqual([RELEASE_BATCH_LIMIT, 3]);
    expect(plan.batches.flat()).toEqual(plan.ids);
  });
});

describe("summarizeProgress / describeOpenWork", () => {
  const members = [...eight.map((r) => ({ id: r.studentId, name: r.studentName })), { id: "u-none", name: "未交同学" }];

  it("counts open work, reasons and the one student who has not submitted", () => {
    const s = summarizeProgress(eight, members);
    expect(s.counts).toEqual({ unscored: 3, review: 1, releasable: 2, released: 2 });
    expect(s.unscored).toEqual({ queued: 1, withdrawn: 0, grading: 1, failed: 1 });
    expect(s.reviewReasons).toEqual([{ reason: "对话记录和系统记录对不上", count: 1 }]);
    expect(s.open).toBe(6);
    expect(s.submittedStudents).toBe(8);
    expect(s.missing).toEqual([{ id: "u-none", name: "未交同学" }]);
    const reviewRow = eight.find((r) => r.reviewReason && r.status === "graded")!;
    expect(s.reviewStudents).toEqual([{ id: reviewRow.studentId, name: reviewRow.studentName }]);
  });

  it("does not list missing students when the roster is unknown", () => {
    expect(summarizeProgress(eight, null).missing).toBeNull();
  });

  it("撤销了批改的不说成排队等批改", () => {
    const withdrawn = row({ id: "w", status: "submitted", score: null, gradeWithdrawn: true, analysisStatus: "pending" });
    expect(describeOpenWork(summarizeProgress([withdrawn], null))).toBe("还有 1 份没处理完：1 份还没出分（1 份撤销了批改，等你重新评分）。");
  });

  it("explains why work is unfinished in one sentence", () => {
    expect(describeOpenWork(summarizeProgress(eight, members))).toBe(
      "还有 6 份没处理完：3 份还没出分（1 份排队等批改，1 份 AI 正在批改，1 份批改失败，需要你重试或手动批改）；1 份需要你复核后才能公布；2 份已出分、等你公布。",
    );
    expect(describeOpenWork(summarizeProgress([], members))).toBe("还没有学生交作业。");
    expect(describeOpenWork(summarizeProgress(eight.slice(6), members))).toBe("已全部处理完：2 份都已公布。");
  });
});

describe("work the teacher pulled back", () => {
  it("stays in 可公布 but is left out of 公布本组 and counted as held back", () => {
    const pulled = row({ id: "back", releaseSuppressed: true });
    expect(progressGroupOf(pulled)).toBe("releasable");
    const plan = buildReleasePlan([...eight, pulled]);
    expect(plan.ids).toEqual(["p1", "p2"]);
    expect(plan.heldBack).toBe(1);
  });
});

// 带「不自动公布」标记的（老师撤回过公布，或以前撤销批改时留下的）：老师不用逐个点开就知道有几份、要逐份公布
describe("work that will not be released automatically", () => {
  const members = eight.map((r) => ({ id: r.studentId, name: r.studentName }));
  it("is counted on the task page and named in the one-sentence summary", () => {
    const held = [row({ id: "h1", releaseSuppressed: true }), row({ id: "h2", releaseSuppressed: true })];
    const summary = summarizeProgress([...eight, ...held], members);
    expect(summary.counts.releasable).toBe(4);
    expect(summary.heldBack).toBe(2);
    expect(describeOpenWork(summary)).toContain("4 份已出分、等你公布（其中 2 份不会自动公布，要逐份点「公布」）");
    expect(summarizeProgress(eight, members).heldBack).toBe(0);
    expect(describeOpenWork(summarizeProgress(eight, members))).not.toContain("不会自动公布");
  });

  it("does not count one that still needs review or is not graded yet (those cannot be released at all)", () => {
    const rows = [row({ id: "hr", releaseSuppressed: true, reviewReason: "引用核对不上" }), row({ id: "hq", releaseSuppressed: true, status: "submitted", analysisStatus: "pending" })];
    expect(summarizeProgress(rows, null).heldBack).toBe(0);
  });
});

describe("撤销批改 confirmation says when the student will see the new grade", () => {
  const now = new Date("2026-12-20T02:00:00Z");
  it("automatic release: soon after the AI or the teacher grades again", () => {
    const text = describeUngradeEffect({ releaseMode: "auto", autoReleaseAt: null, heldBack: false, now });
    expect(text).toContain("按这个任务的公布方式");
    expect(text).toContain("自动公布，AI 批完或你打完分，学生很快就能看到");
    expect(describeUngradeEffect({ releaseMode: "auto", autoReleaseAt: "2026-12-19T02:00:00Z", heldBack: false, now })).toBe(text);
  });
  it("automatic release at a later time: at that time", () => {
    const text = describeUngradeEffect({ releaseMode: "auto", autoReleaseAt: "2026-12-21T02:00:00Z", heldBack: false, now });
    expect(text).toMatch(/定在 .+ 自动公布，到时间学生就能看到/);
    expect(text).not.toContain("很快");
  });
  it("manual release: only when the teacher releases", () => {
    const text = describeUngradeEffect({ releaseMode: "manual", autoReleaseAt: null, heldBack: false, now });
    expect(text).toContain("手动公布，要你点「公布」学生才看得到");
    expect(describeUngradeEffect({ releaseMode: null, autoReleaseAt: null, heldBack: false, now })).toBe(text);
  });
  it("a submission whose release the teacher pulled back stays held whatever the task setting", () => {
    for (const releaseMode of ["auto", "manual"] as const) {
      const text = describeUngradeEffect({ releaseMode, autoReleaseAt: null, heldBack: true, now });
      expect(text).toContain("重新出分后仍不会自动公布，要你单独点「公布」");
      expect(text).not.toContain("很快");
    }
  });
});

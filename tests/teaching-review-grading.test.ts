import { beforeEach, describe, expect, it, vi } from "vitest";

// 新教学模式的评分结果接到「需复核」：有原因就不出分、不公布；重新批改按这次结果更新；对话对不上的原因一直保留
const calls: Array<Record<string, unknown>> = [];
vi.mock("@/lib/services/submission.service", async () => {
  const actual = await vi.importActual<typeof import("@/lib/services/submission.service")>("@/lib/services/submission.service");
  return { ...actual, updateSubmissionGrade: vi.fn(async (_id: string, data: Record<string, unknown>) => { calls.push(data); return { id: _id }; }) };
});
vi.mock("@/lib/services/audit.service", () => ({ logAuditEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/services/ai.service", () => ({ evaluateSimulation: vi.fn(), aiGenerateJSON: vi.fn() }));
vi.mock("@/lib/services/feature-flag.service", () => ({ isFeaturePaused: vi.fn(async () => false) }));
vi.mock("@/lib/db/prisma", () => ({ prisma: { submission: { findUnique: vi.fn() } } }));

import { prisma } from "@/lib/db/prisma";
import * as aiService from "@/lib/services/ai.service";
import { isFeaturePaused } from "@/lib/services/feature-flag.service";
import { gradeSubmission } from "@/lib/services/grading.service";
import { studentTaskView } from "@/lib/utils/student-task-view";

const submission = (opts: { plan?: unknown; reviewReason?: string | null } = {}) => ({
  id: "sub-1",
  studentId: "stu-1",
  taskType: "simulation",
  taskId: "task-1",
  taskInstanceId: "ti-1",
  status: "submitted",
  reviewReason: opts.reviewReason ?? null,
  submittedAt: new Date("2026-12-16T01:00:00Z"),
  simulationSubmission: { transcript: [{ role: "ai", text: "你好" }, { role: "student", text: "请问你每月奶茶花多少？" }], assets: null },
  task: {
    taskName: "访谈",
    taskType: "simulation",
    requirements: "",
    simulationConfig: { scenario: "存钱", evaluatorPersona: "", strictnessLevel: "MODERATE", teachingPlan: opts.plan ?? null },
    scoringCriteria: [{ id: "c1", name: "需求分析", maxPoints: 10, description: "" }],
  },
  taskInstance: { id: "ti-1", releaseMode: "auto", autoReleaseAt: null, dueAt: null, createdBy: "tea-1" },
});
const evaluation = (reviewReasons: string[]) => ({
  totalScore: 8, maxScore: 10, feedback: "好", reviewReasons, conceptTags: [],
  rubricBreakdown: [{ criterionId: "c1", score: 8, maxScore: 10, comment: "好", evidence: [] }],
});
const graded = () => calls.find((c) => c.status === "graded")!;
const plan = { mode: "practice", role: "customer", privateFacts: "", ledger: [], proofRules: [] };

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  vi.mocked(isFeaturePaused).mockResolvedValue(false);
});

describe("新教学模式评分接到「需复核」", () => {
  it("任务打开了新教学模式才把设置交给评分；暂停开关或没打开都照旧", async () => {
    vi.mocked(aiService.evaluateSimulation).mockResolvedValue(evaluation([]) as never);
    vi.mocked(prisma.submission.findUnique).mockResolvedValue(submission({ plan }) as never);
    await gradeSubmission("sub-1");
    expect(vi.mocked(aiService.evaluateSimulation).mock.calls[0][1].teaching?.plan).toMatchObject({ mode: "practice" });

    vi.mocked(isFeaturePaused).mockResolvedValue(true);
    await gradeSubmission("sub-1");
    expect(vi.mocked(aiService.evaluateSimulation).mock.calls[1][1].teaching).toBeUndefined();

    vi.mocked(isFeaturePaused).mockResolvedValue(false);
    vi.mocked(prisma.submission.findUnique).mockResolvedValue(submission() as never);
    await gradeSubmission("sub-1");
    expect(vi.mocked(aiService.evaluateSimulation).mock.calls[2][1].teaching).toBeUndefined();
  });

  it("概念标签跟着成绩存下来，全班薄弱点汇总靠它", async () => {
    vi.mocked(aiService.evaluateSimulation).mockResolvedValue({ ...evaluation([]), conceptTags: ["复利"] } as never);
    vi.mocked(prisma.submission.findUnique).mockResolvedValue(submission() as never);
    await gradeSubmission("sub-1");
    expect(graded()).toMatchObject({ score: 8, conceptTags: ["复利"] });
  });

  it("评分列出原因：标需复核，不出分、不公布（即使是自动公布的任务）", async () => {
    vi.mocked(prisma.submission.findUnique).mockResolvedValue(submission({ plan }) as never);
    vi.mocked(aiService.evaluateSimulation).mockResolvedValue(evaluation(["需求分析需老师核对（评分时拿不准或证据不全）"]) as never);
    await gradeSubmission("sub-1");
    expect(graded()).toMatchObject({ score: null, releasedAt: null, reviewReason: "AI 评分需老师复核：需求分析需老师核对（评分时拿不准或证据不全）" });
    expect((graded().evaluation as { totalScore: number }).totalScore).toBe(8);
  });

  it("没有原因：照常出分、自动公布", async () => {
    vi.mocked(prisma.submission.findUnique).mockResolvedValue(submission({ plan }) as never);
    vi.mocked(aiService.evaluateSimulation).mockResolvedValue(evaluation([]) as never);
    await gradeSubmission("sub-1");
    expect(graded()).toMatchObject({ score: 8, reviewReason: null });
    expect(graded().releasedAt).toBeInstanceOf(Date);
  });

  it("重新批改：上次 AI 评分留下的原因按这次结果清掉", async () => {
    vi.mocked(prisma.submission.findUnique).mockResolvedValue(submission({ plan, reviewReason: "AI 评分需老师复核：需求分析缺少学生作答证据" }) as never);
    vi.mocked(aiService.evaluateSimulation).mockResolvedValue(evaluation([]) as never);
    await gradeSubmission("sub-1");
    expect(graded()).toMatchObject({ score: 8, reviewReason: null });
  });

  it("对话对不上系统记录的原因一直保留，不被评分结果覆盖", async () => {
    vi.mocked(prisma.submission.findUnique).mockResolvedValue(submission({ plan, reviewReason: "第 2 条客户回复和系统记录对不上" }) as never);
    vi.mocked(aiService.evaluateSimulation).mockResolvedValue(evaluation(["需求分析缺少学生作答证据"]) as never);
    await gradeSubmission("sub-1");
    expect(graded()).toMatchObject({ score: null, releasedAt: null });
    expect(graded()).not.toHaveProperty("reviewReason");
  });
  it("学生看不到 AI 评分要老师复核的原因", () => {
    const view = studentTaskView({ reviewReason: "x", simulationSubmission: { evaluation: { totalScore: 8, reviewReasons: ["需求分析缺少学生作答证据"] } } });
    expect(JSON.stringify(view)).not.toContain("缺少学生作答证据");
    expect(view.simulationSubmission.evaluation.totalScore).toBe(8);
  });
});

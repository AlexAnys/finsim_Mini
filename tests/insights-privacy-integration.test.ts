import { afterEach, expect, it, vi } from "vitest";
import { generateText } from "ai";
import { prisma } from "@/lib/db/prisma";
import { aggregateInsights } from "@/lib/services/insights.service";
import { getScopeTeachingAdvice } from "@/lib/services/scope-insights.service";
import { getAnalyticsV2Diagnosis } from "@/lib/services/analytics-v2.service";

vi.mock("@/lib/db/prisma", () => ({ prisma: {
  taskInstance: { findUnique: vi.fn(), findMany: vi.fn() },
  submission: { findMany: vi.fn() },
  user: { findMany: vi.fn() },
  scoringCriterion: { findMany: vi.fn(async () => []) },
  analysisReport: { findFirst: vi.fn(), upsert: vi.fn(async () => ({ id: "report" })), create: vi.fn() },
  aiToolSetting: { findUnique: vi.fn(async () => null) },
  aiRun: { create: vi.fn(async () => ({ id: "run" })), update: vi.fn() },
} }));
vi.mock("@/lib/services/analytics-v2.service", () => ({
  getAnalyticsV2Diagnosis: vi.fn(), isRiskChapter: vi.fn(),
}));
// 保留真实提示词、服务、输出校验和审计链路，只在 SDK 出口拦住生成请求。
vi.mock("ai", () => ({ generateText: vi.fn() }));
afterEach(() => vi.unstubAllEnvs());

it("任务洞察、共性问题及后续建议的 SDK 请求和调用记录都没有原始学生身份", async () => {
  vi.stubEnv("DEEPSEEK_API_KEY", "test-only");
  const student = { id: "54615712-f2b2-4f50-bd86-248d8005c867", name: "合成案例甲" };
  const id = "ae4a5e70-c837-416a-8167-1cb28fd309ce";
  const instance = { id: "i", taskId: "t", title: "需求", taskType: "simulation" };
  const feedback = `${student.name}需要练习 ${student.id} ${id}`;
  vi.mocked(prisma.taskInstance.findUnique).mockResolvedValue(instance as never);
  vi.mocked(prisma.taskInstance.findMany).mockResolvedValue([instance] as never);
  vi.mocked(prisma.user.findMany).mockResolvedValue([student] as never);
  vi.mocked(prisma.submission.findMany).mockResolvedValue([{
    id, student, studentId: student.id, taskInstanceId: instance.id, score: 2, maxScore: 10,
    simulationSubmission: {
      transcript: [{ role: "student", text: feedback }],
      evaluation: { feedback, rubricBreakdown: [{ criterionId: "c", criterionName: "提问", score: 2, maxScore: 10, comment: feedback }] },
    },
  }] as never);
  vi.mocked(getAnalyticsV2Diagnosis).mockResolvedValue({
    scope: { courseTitle: "测试课", classIds: [] }, kpis: {}, chapterDiagnostics: [],
    studentInterventions: [{ studentId: student.id, studentName: student.name, reason: "low_score", selectedScore: 2 }],
  } as never);
  const responses = [
    { commonIssues: [], highlights: [{ submissionId: "SUB01", quote: "学生S01需要练习" }] },
    { commonIssues: [{ title: "提问", description: "学生S01还需提问", frequency: 1, relatedCriterion: "提问", evidenceIds: ["EV01"] }] },
    { knowledgeGoals: [], pedagogyAdvice: [], focusGroups: [
      { group: "练习组", action: "提问", evidence: "学生S01", studentAliases: ["学生S01"] },
    ], nextSteps: [] },
  ];
  vi.mocked(generateText).mockImplementation(async () => ({ text: JSON.stringify(responses.shift()) }) as never);
  const result = await aggregateInsights("i", "teacher");
  expect(result.commonIssues.highlights[0]).toMatchObject({ submissionId: id, studentName: student.name });
  const advice = await getScopeTeachingAdvice({ courseId: "course" }, { teacherId: "teacher" });
  expect(advice.focusGroups[0]).toMatchObject({ studentIds: [student.id], evidence: student.name });

  expect(generateText).toHaveBeenCalledTimes(3);
  expect(prisma.aiRun.create).toHaveBeenCalledTimes(3);
  for (const [i, [request]] of vi.mocked(generateText).mock.calls.entries()) {
    const sent = JSON.stringify([request.system, request.prompt]);
    const [{ data }] = vi.mocked(prisma.aiRun.create).mock.calls[i];
    expect(sent).toContain(["SUB01", "EV01", "学生S01还需提问"][i]);
    expect(sent).toContain("学生S01");
    expect(data).toMatchObject({ promptVersion: ["v3", "v2", "v4"][i], metadata: [
      { tool: "taskInsights", taskInstanceId: "i" }, { tool: "commonIssues", courseId: "course" }, { tool: "teachingAdvice", courseId: "course" },
    ][i] });
    expect(data).not.toHaveProperty("summary");
    for (const raw of [student.name, student.id, id]) {
      expect(sent).not.toContain(raw);
      expect(JSON.stringify(data)).not.toContain(raw);
    }
  }
});

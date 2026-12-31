import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    taskInstance: { findUnique: vi.fn() },
    submission: { findMany: vi.fn() },
    analysisReport: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
      upsert: vi.fn(),
    },
  },
}));

vi.mock("@/lib/services/ai.service", () => ({
  aiGenerateJSON: vi.fn(),
}));

import { prisma } from "@/lib/db/prisma";
import { aiGenerateJSON } from "@/lib/services/ai.service";
import {
  aggregateInsights,
  getCachedInsights,
} from "@/lib/services/insights.service";

const mk = (fn: unknown) => fn as ReturnType<typeof vi.fn>;

beforeEach(() => vi.clearAllMocks());

describe("getCachedInsights", () => {
  it("returns null when no AnalysisReport exists", async () => {
    mk(prisma.analysisReport.findUnique).mockResolvedValue(null);
    const result = await getCachedInsights("ti1", "teacher1");
    expect(result).toBeNull();
  });

  it("returns null when report exists but has no commonIssues yet", async () => {
    mk(prisma.analysisReport.findUnique).mockResolvedValue({
      id: "r1",
      commonIssues: null,
      aggregatedAt: null,
      studentCount: 0,
    });
    const result = await getCachedInsights("ti1", "teacher1");
    expect(result).toBeNull();
  });

  it("returns parsed cache when report has aggregated data", async () => {
    const aggregatedAt = new Date("2026-04-25T10:00:00Z");
    mk(prisma.analysisReport.findUnique).mockResolvedValue({
      id: "r1",
      commonIssues: { commonIssues: [], highlights: [], weaknessConcepts: [] },
      aggregatedAt,
      studentCount: 12,
    });
    const result = await getCachedInsights("ti1", "teacher1");
    expect(result).not.toBeNull();
    expect(result?.studentCount).toBe(12);
    expect(result?.aggregatedAt).toBe(aggregatedAt);
    expect(result?.reportId).toBe("r1");
  });
});

describe("aggregateInsights", () => {
  function mockFeedback(feedback: string) {
    mk(prisma.taskInstance.findUnique).mockResolvedValue({ id: "i", title: "测试", taskType: "simulation" });
    mk(prisma.submission.findMany).mockResolvedValue(Array.from({ length: 20 }, (_, i) => ({
      id: `submission-${i}`, score: 80,
      student: { id: `student-${i}`, name: i === 0 ? "合成甲" : `样本${i + 1}号` },
      simulationSubmission: { evaluation: { feedback: i === 0 ? feedback : "" } },
    })));
    mk(prisma.analysisReport.upsert).mockResolvedValue({ id: "r" });
  }

  it("模型逐字引用发出的评语时，保留学生本人和紧随的数字", async () => {
    mockFeedback("合成甲3次追问，合成甲85分，合成甲2024年入学");
    mk(aiGenerateJSON).mockImplementationOnce(async (_feature, _teacher, _system, prompt: string) => ({
      commonIssues: [],
      highlights: [{ submissionId: "SUB01", quote: prompt.match(/feedback=(.*)/)?.[1] }],
    }));
    const { commonIssues } = await aggregateInsights("i", "t");
    const prompt = mk(aiGenerateJSON).mock.calls[0][3];
    // 记录里不存原文，出错时靠这两样认出是哪个任务的哪种分析
    expect(mk(aiGenerateJSON).mock.calls[0][6].metadata).toEqual({ tool: "taskInsights", taskInstanceId: "i" });
    expect(prompt).toContain("feedback=学生S01 3次追问，学生S01 85分，学生S01 2024年入学");
    expect(prompt).not.toContain("合成甲");
    expect(commonIssues.highlights).toEqual([{
      submissionId: "submission-0", studentName: "合成甲", quote: "合成甲 3次追问，合成甲 85分，合成甲 2024年入学",
    }]);
  });

  it("AI 引用的评语比要求的 80 字长一点，也整句给老师看", async () => {
    const quote = "追问".repeat(45) + "。";
    mockFeedback(quote);
    mk(aiGenerateJSON).mockResolvedValueOnce({ commonIssues: [], highlights: [{ submissionId: "SUB01", quote }] });
    const { commonIssues } = await aggregateInsights("i", "t");
    expect(commonIssues.highlights[0].quote).toBe(quote);
  });

  it("任务评语第 400 字切进学生S12 时，发出和引用的内容都不留学生S1", async () => {
    const prefix = "问".repeat(392) + "继续追问";
    mockFeedback(prefix + "样本12号的预算");
    mk(aiGenerateJSON).mockResolvedValueOnce({
      commonIssues: [], highlights: [
        { submissionId: "SUB01", quote: "继续追问学生S1" },
        { submissionId: "SUB01", quote: "继续追问" },
      ],
    });
    const { commonIssues } = await aggregateInsights("i", "t");
    expect(mk(aiGenerateJSON).mock.calls[0][3]).toContain(`feedback=${prefix}\n`);
    expect(commonIssues.highlights).toEqual([{ submissionId: "submission-0", studentName: "合成甲", quote: "继续追问" }]);
  });

  it("评语发出了完整代号，模型引用只截取前几位时丢弃该亮点", async () => {
    mockFeedback("继续追问样本12号的预算");
    mk(aiGenerateJSON).mockResolvedValueOnce({
      commonIssues: [], highlights: [
        { submissionId: "SUB01", quote: "继续追问学生S1" },
        { submissionId: "SUB01", quote: "继续追问学生S12" },
      ],
    });
    const { commonIssues } = await aggregateInsights("i", "t");
    expect(mk(aiGenerateJSON).mock.calls[0][3]).toContain("feedback=继续追问学生S12的预算");
    expect(commonIssues.highlights).toEqual([{
      submissionId: "submission-0", studentName: "合成甲", quote: "继续追问样本12号",
    }]);
  });

  it("throws INSTANCE_NOT_FOUND when instance missing", async () => {
    mk(prisma.taskInstance.findUnique).mockResolvedValue(null);
    await expect(aggregateInsights("missing", "t1")).rejects.toThrow(
      "INSTANCE_NOT_FOUND"
    );
  });

  it("throws NO_GRADED_SUBMISSIONS when no graded submissions", async () => {
    mk(prisma.taskInstance.findUnique).mockResolvedValue({
      id: "ti1",
      taskId: "t1",
      title: "Test",
      taskType: "simulation",
    });
    mk(prisma.submission.findMany).mockResolvedValue([]);
    await expect(aggregateInsights("ti1", "t1")).rejects.toThrow(
      "NO_GRADED_SUBMISSIONS"
    );
  });

  it("PR-FIX-3 C5: gracefully aggregates when no submission has conceptTags (empty weaknessConcepts, AI still runs)", async () => {
    mk(prisma.taskInstance.findUnique).mockResolvedValue({
      id: "ti1",
      taskId: "t1",
      title: "Test",
      taskType: "simulation",
    });
    mk(prisma.submission.findMany).mockResolvedValue([
      {
        id: "s1",
        score: 80,
        student: { id: "u1", name: "甲" },
        simulationSubmission: {
          conceptTags: [],
          evaluation: { feedback: "good" },
        },
        quizSubmission: null,
        subjectiveSubmission: null,
      },
    ]);
    mk(aiGenerateJSON).mockResolvedValue({ commonIssues: [], highlights: [] });
    mk(prisma.analysisReport.upsert).mockResolvedValue({ id: "r-empty" });

    const result = await aggregateInsights("ti1", "t1");

    // 不抛 NO_CONCEPT_TAGS（C5 移除了 throw）
    expect(result.commonIssues.weaknessConcepts).toEqual([]);
    expect(result.studentCount).toBe(1);
    expect(result.reportId).toBe("r-empty");
    // PR-FIX-3 C5: AI 仍跑（commonIssues/highlights 仍要尝试聚合，即使 weaknessConcepts 空）
    expect(mk(aiGenerateJSON)).toHaveBeenCalledTimes(1);
  });

  it("aggregates: deterministic tag counts + AI for issues + cache write (create path)", async () => {
    mk(prisma.taskInstance.findUnique).mockResolvedValue({
      id: "ti1",
      taskId: "t1",
      title: "Test",
      taskType: "simulation",
    });
    mk(prisma.submission.findMany).mockResolvedValue([
      {
        id: "s1",
        score: 88,
        student: { id: "u1", name: "甲" },
        simulationSubmission: {
          conceptTags: ["CAPM", "资产配置"],
          evaluation: { feedback: "甲的反馈" },
        },
        quizSubmission: null,
        subjectiveSubmission: null,
      },
      {
        id: "s2",
        score: 70,
        student: { id: "u2", name: "乙" },
        simulationSubmission: {
          conceptTags: ["CAPM"],
          evaluation: { feedback: "乙的反馈" },
        },
        quizSubmission: null,
        subjectiveSubmission: null,
      },
      {
        id: "s3",
        score: 60,
        student: { id: "u3", name: "丙" },
        simulationSubmission: {
          conceptTags: ["CAPM"],
          evaluation: { feedback: "丙的反馈" },
        },
        quizSubmission: null,
        subjectiveSubmission: null,
      },
    ]);
    mk(aiGenerateJSON).mockResolvedValue({
      commonIssues: [
        { title: "问题 A", description: "描述 A", studentCount: 999, evidenceSubmissionIds: ["SUB01", "SUB02", "not-in-input"] },
      ],
      highlights: [
        { submissionId: "SUB01", quote: "甲的反馈" },
      ],
    });
    mk(prisma.analysisReport.upsert).mockResolvedValue({ id: "r-new" });

    const result = await aggregateInsights("ti1", "teacher1");

    expect(result.studentCount).toBe(3);
    expect(result.reportId).toBe("r-new");
    // Tag counts dedupe by student: CAPM appears in 3 distinct students
    expect(result.commonIssues.weaknessConcepts).toEqual([
      { tag: "CAPM", count: 3 },
      { tag: "资产配置", count: 1 },
    ]);
    expect(result.commonIssues.commonIssues).toHaveLength(1);
    expect(result.commonIssues.commonIssues[0].studentCount).toBe(2);
    expect(result.commonIssues.highlights).toHaveLength(1);

    // Verifies AI was called with feature 'insights'
    // PR-1 E: builder caller 现在多传 maxRetries + { promptVersion } 两个参数
    expect(mk(aiGenerateJSON)).toHaveBeenCalledWith(
      "insights",
      "teacher1",
      expect.any(String),
      expect.stringContaining("学生反馈片段"),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ promptVersion: expect.any(String) }),
    );
    // PR-FIX-2 B6: 现在用 upsert 替代 findFirst+create/update
    expect(mk(prisma.analysisReport.upsert)).toHaveBeenCalledTimes(1);
    expect(mk(prisma.analysisReport.create)).not.toHaveBeenCalled();
    expect(mk(prisma.analysisReport.update)).not.toHaveBeenCalled();
  });

  it("只用已发送的代号取证和核实引用，同名作者不会串人", async () => {
    const name = "合成样本乙";
    const students = ["57b4842d-82ca-4393-a424-b63f8e8e9b2d", "9ffcffe7-5629-48c6-9b73-9894aa690090"];
    const ids = ["ca60a14c-76b5-40e5-8eea-4027a4ccfe02", "eaf05496-ed79-489f-a658-b2309f92d1bb"];
    mk(prisma.taskInstance.findUnique).mockResolvedValue({ id: "i", title: "测试", taskType: "simulation" });
    mk(prisma.submission.findMany).mockResolvedValue(students.map((id, i) => ({
      id: ids[i], score: 75, student: { id, name },
      simulationSubmission: { evaluation: { feedback: name + "的反馈" + id + ids[i] } },
    })));
    mk(aiGenerateJSON).mockResolvedValue({
      commonIssues: [{ title: "学生S01", description: "学生S02 见SUB02", evidenceSubmissionIds: ["SUB02", "SUB02", ids[0]] }],
      highlights: [
        { submissionId: "SUB02", quote: "学生S02的反馈" },
        { submissionId: "SUB01", quote: "学生S02的反馈" },
        { submissionId: ids[0], quote: "的反馈" },
      ],
    });
    mk(prisma.analysisReport.upsert).mockResolvedValue({ id: "r" });
    const { commonIssues } = await aggregateInsights("i", "t");
    const sent = mk(aiGenerateJSON).mock.calls[0].slice(2, 4).join("");
    for (const privateValue of [name, ...students, ...ids]) expect(sent).not.toContain(privateValue);
    expect(sent).toContain("SUB02");
    expect(sent).toContain("学生S02的反馈");
    expect(commonIssues.commonIssues[0]).toMatchObject({ title: name, studentCount: 1 });
    expect(commonIssues.highlights).toEqual([{ submissionId: ids[1], studentName: name, quote: name + "的反馈" }]);
    expect(JSON.stringify(commonIssues)).not.toMatch(/学生S\d|SUB02/);
  });

  it("updates existing AnalysisReport on re-aggregate (upsert path)", async () => {
    mk(prisma.taskInstance.findUnique).mockResolvedValue({
      id: "ti1",
      taskId: "t1",
      title: "Test",
      taskType: "subjective",
    });
    mk(prisma.submission.findMany).mockResolvedValue([
      {
        id: "s1",
        score: 80,
        student: { id: "u1", name: "甲" },
        simulationSubmission: null,
        quizSubmission: null,
        subjectiveSubmission: {
          conceptTags: ["复利"],
          evaluation: { feedback: "ok" },
        },
      },
    ]);
    mk(aiGenerateJSON).mockResolvedValue({
      commonIssues: [],
      highlights: [],
    });
    mk(prisma.analysisReport.upsert).mockResolvedValue({ id: "r-existing" });

    const result = await aggregateInsights("ti1", "teacher1");

    expect(result.reportId).toBe("r-existing");
    // PR-FIX-2 B6: upsert 一次，DB 决定 insert vs update（取决于 unique constraint hit）
    expect(mk(prisma.analysisReport.upsert)).toHaveBeenCalledTimes(1);
    expect(mk(prisma.analysisReport.create)).not.toHaveBeenCalled();
    expect(mk(prisma.analysisReport.update)).not.toHaveBeenCalled();
  });

  it("counts concept tags from quiz/subjective sources too", async () => {
    mk(prisma.taskInstance.findUnique).mockResolvedValue({
      id: "ti1",
      taskId: "t1",
      title: "Test",
      taskType: "subjective",
    });
    mk(prisma.submission.findMany).mockResolvedValue([
      {
        id: "s1",
        score: 80,
        student: { id: "u1", name: "甲" },
        simulationSubmission: null,
        quizSubmission: null,
        subjectiveSubmission: {
          conceptTags: ["复利", "通胀"],
          evaluation: { feedback: "f1" },
        },
      },
      {
        id: "s2",
        score: 70,
        student: { id: "u2", name: "乙" },
        simulationSubmission: null,
        quizSubmission: { conceptTags: ["通胀"], evaluation: null },
        subjectiveSubmission: null,
      },
    ]);
    mk(aiGenerateJSON).mockResolvedValue({ commonIssues: [], highlights: [] });
    mk(prisma.analysisReport.upsert).mockResolvedValue({ id: "r1" });

    const result = await aggregateInsights("ti1", "t1");
    expect(result.commonIssues.weaknessConcepts).toContainEqual({
      tag: "通胀",
      count: 2,
    });
    expect(result.commonIssues.weaknessConcepts).toContainEqual({
      tag: "复利",
      count: 1,
    });
  });
});

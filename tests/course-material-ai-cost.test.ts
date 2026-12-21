import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 功能评审（12-21）看到「课程素材出题」近 14 天 10 次全是「费用未记录」。
// 查下来那 10 次都发生在 12-16 价目表补上 deepseek-v4-* 之前，之后没人再用过；代码本身会记。
// 这条测试走一遍真实的课程素材处理（摘要 + 大纲两次 AI 调用），按正式站的配置
// （模型变量全空，用模型配置里的默认模型），锁住每次调用都按实际用的模型记下费用。

vi.mock("@/lib/db/prisma", () => ({
  prisma: {
    aiRun: { create: vi.fn(), update: vi.fn() },
    aiToolSetting: { findUnique: vi.fn() },
    courseKnowledgeSource: { findUnique: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("fs/promises", () => ({
  readFile: vi.fn(),
  unlink: vi.fn(),
}));

vi.mock("@/lib/services/document-ingestion.service", () => ({
  detectDocumentKind: vi.fn(() => "docx"),
  extractDocumentText: vi.fn(),
  isReadableExtractedText: vi.fn(() => true),
  toKnowledgeSourceKind: vi.fn(() => "docx"),
}));

vi.mock("ai", () => ({
  generateText: vi.fn(),
  streamText: vi.fn(),
}));

import { prisma } from "@/lib/db/prisma";
import { readFile } from "fs/promises";
import { generateText } from "ai";
import { extractDocumentText } from "@/lib/services/document-ingestion.service";
import { estimateCostUSD } from "@/lib/services/ai.service";
import { processCourseKnowledgeSource } from "@/lib/services/course-knowledge-source.service";
import policy from "@/lib/ai/text-model-policy.json";

const mk = (fn: unknown) => fn as ReturnType<typeof vi.fn>;

// 正式站 deploy.yml 只给了 DeepSeek 和 MiMo 的钥匙，AI_*_PROVIDER / AI_*_MODEL 都是空的。
const AI_ENV = [
  "AI_PROVIDER", "AI_FALLBACK_PROVIDER", "AI_TASK_DRAFT_PROVIDER", "AI_TASK_DRAFT_MODEL",
  "AI_TASK_DRAFT_FALLBACK_PROVIDER", "AI_TASK_DRAFT_FALLBACK_MODEL", "AI_FALLBACK_MODEL",
  "DEEPSEEK_API_KEY", "DEEPSEEK_MODEL", "DEEPSEEK_BASE_URL",
] as const;
const savedEnv: Partial<Record<(typeof AI_ENV)[number], string | undefined>> = {};

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of AI_ENV) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  process.env.DEEPSEEK_API_KEY = "test-key";

  mk(prisma.aiToolSetting.findUnique).mockResolvedValue(null); // 老师没在 AI 设置里改过
  mk(prisma.aiRun.create).mockImplementation(async () => ({ id: `run-${mk(prisma.aiRun.create).mock.calls.length}` }));
  mk(prisma.aiRun.update).mockResolvedValue({});
  mk(prisma.courseKnowledgeSource.update).mockImplementation(async ({ data }: { data: unknown }) => data);
  mk(prisma.courseKnowledgeSource.findUnique).mockResolvedValue({
    id: "src-1",
    courseId: "course-1",
    fileName: "教学大纲.docx",
    filePath: "course-1/syllabus.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    sourceType: "syllabus",
  });
  mk(readFile).mockResolvedValue(Buffer.from("docx"));
  mk(extractDocumentText).mockResolvedValue({
    kind: "docx",
    status: "ready",
    text: "第一章 个人理财概述。第二章 现金流管理。",
    warnings: [],
  });
});

afterEach(() => {
  for (const key of AI_ENV) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe("课程素材出题（taskDraft）按实际用的模型记费用", () => {
  it("摘要和大纲两次调用都记下 tokens 和费用，模型是正式站的默认模型", async () => {
    mk(generateText)
      .mockResolvedValueOnce({
        text: JSON.stringify({ summary: "个人理财课程大纲", conceptTags: ["现金流"] }),
        usage: { inputTokens: 2400, outputTokens: 300 },
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({ chapters: [{ title: "个人理财概述", sections: [{ title: "理财目标" }] }] }),
        usage: { inputTokens: 3100, outputTokens: 1800 },
      });

    const result = await processCourseKnowledgeSource("src-1", "teacher-1");
    expect(result).toMatchObject({ status: "ready", error: null });

    const expectedModel = policy.tools.taskDraft;
    const creates = mk(prisma.aiRun.create).mock.calls.map(([arg]) => arg.data);
    expect(creates).toHaveLength(2);
    for (const run of creates) {
      expect(run).toMatchObject({ feature: "taskDraft", provider: "deepseek", model: expectedModel });
    }

    const finishes = mk(prisma.aiRun.update).mock.calls.map(([arg]) => arg.data);
    expect(finishes).toEqual([
      expect.objectContaining({
        status: "succeeded", inputTokens: 2400, outputTokens: 300,
        costEstUSD: estimateCostUSD(expectedModel, 2400, 300),
      }),
      expect.objectContaining({
        status: "succeeded", inputTokens: 3100, outputTokens: 1800,
        costEstUSD: estimateCostUSD(expectedModel, 3100, 1800),
      }),
    ]);
    for (const run of finishes) expect(run.costEstUSD).toBeGreaterThan(0);
  });
});

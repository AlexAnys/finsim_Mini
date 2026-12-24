import { prisma } from "@/lib/db/prisma";
import { getToolPromptPreview } from "@/lib/ai/prompts/preview";

/**
 * AI 工具元数据（教师 UI `/teacher/ai-settings` 显示）。
 *
 * PR-1 Candidate E (review-ai F-10)：basePromptPreview 不再手写副本（曾与运行时分叉），
 * 改由 `getToolPromptPreview(toolKey)` 派生 — 单源 = `lib/ai/prompts/{feature}` builder。
 */
interface AiToolDefinitionStatic {
  key: string;
  label: string;
  category: string;
  description: string;
}

interface AiToolDefinition extends AiToolDefinitionStatic {
  /** 运行时派生自 builder.systemPrompt，与真 prompt 单源 */
  basePromptPreview: string;
}

const AI_TOOL_DEFINITIONS_STATIC: AiToolDefinitionStatic[] = [
  {
    key: "simulationChat",
    label: "模拟对话回复",
    category: "课堂任务 · 模拟对话",
    description: "学生对话时的 AI 客户回复、情绪与追问提示。",
  },
  {
    key: "simulationGrading",
    label: "模拟对话批改",
    category: "课堂任务 · 模拟对话",
    description: "模拟对话结束后的 rubric 评分、评语和概念标签。",
  },
  {
    key: "taskDraft",
    label: "课程素材任务草稿",
    category: "课堂任务 · 出题生成",
    description: "任务向导中基于课程素材生成 Quiz、主观题或模拟对话完整草稿。",
  },
  {
    key: "quizDraft",
    label: "Quiz 生成",
    category: "课堂任务 · 出题生成",
    description: "在课程里新建测验时，点「AI 出题」生成单选、多选、判断、简答题。",
  },
  {
    key: "subjectiveDraft",
    label: "主观题生成",
    category: "课堂任务 · 出题生成",
    description: "生成主观题、参考答案与评分标准。",
  },
  {
    key: "importParse",
    label: "PDF/文档题目导入",
    category: "课堂任务 · 出题生成",
    description: "从 PDF、DOCX、ZIP 等材料识别题目并结构化为题库格式。",
  },
  {
    key: "quizGrade",
    label: "测验简答/标签批改",
    category: "课堂任务 · 批改",
    description: "Quiz 中简答题评分，以及测验概念标签提取。",
  },
  {
    key: "subjectiveGrade",
    label: "主观题批改",
    category: "课堂任务 · 批改",
    description: "主观题提交后的 rubric 评分、评语和概念标签。",
  },
  {
    key: "studyBuddy",
    label: "学习伙伴",
    category: "学生支持",
    description: "学生按课程、章节和任务上下文发起提问后的学习引导与总结。",
  },
  {
    key: "insights",
    label: "单个任务洞察",
    category: "教学洞察",
    description: "基于提交反馈生成班级层面的弱点、建议和复盘摘要。",
  },
  {
    key: "weeklyInsight",
    label: "AI 周洞察",
    category: "教学洞察",
    description: "教师工作台和 Analytics V2 的一周备课洞察。",
  },
  {
    key: "lessonPolish",
    label: "教案完善",
    category: "AI 工作助手",
    description: "上传或粘贴教案后，补充教学目标、活动、评价和课堂话术。",
  },
  {
    key: "ideologyMining",
    label: "思政挖掘",
    category: "AI 工作助手",
    description: "从专业课材料中自然提炼课程思政融合点。",
  },
  {
    key: "questionAnalysis",
    label: "搜题与解析",
    category: "AI 工作助手",
    description: "识别题型、知识点、解题步骤、易错点和教学提示。",
  },
  {
    key: "examCheck",
    label: "试卷检查",
    category: "AI 工作助手",
    description: "上传标准答案、评分规则和学生试卷后辅助批改。",
  },
];

/**
 * 运行时把 static 定义 + 真 builder 派生的 preview 拼成完整 AiToolDefinition。
 * 每次调用都拿"现在 builder 里到底是什么 prompt"，杜绝手写副本漂移。
 */
export const AI_TOOL_DEFINITIONS: AiToolDefinition[] = AI_TOOL_DEFINITIONS_STATIC.map(
  (definition) => ({
    ...definition,
    basePromptPreview: getToolPromptPreview(definition.key),
  }),
);

const THINKING_TOOLS = ["simulationGrading", "quizGrade", "subjectiveGrade", "lessonPolish", "ideologyMining"];

const LEGACY_TOOL_KEY_FALLBACKS: Record<string, string> = {
  simulationChat: "simulation",
};

export async function listAiToolSettings(teacherId: string) {
  const rows = await prisma.aiToolSetting.findMany({
    where: { teacherId },
    orderBy: { toolKey: "asc" },
  });
  const map = new Map(rows.map((row) => [row.toolKey, row]));

  return AI_TOOL_DEFINITIONS.map((definition) => {
    const row = map.get(definition.key) ?? map.get(LEGACY_TOOL_KEY_FALLBACKS[definition.key] ?? "");
    const thinkingSupported = THINKING_TOOLS.includes(definition.key);
    return {
      ...definition,
      thinking: thinkingSupported ? (row?.thinking || "disabled") : "disabled",
      thinkingSupported,
      temperature: row?.temperature ?? null,
      systemPromptSuffix: row?.systemPromptSuffix || "",
      enableSearch: false,
      strictness: row?.strictness || "balanced",
      outputStyle: row?.outputStyle || "structured",
      updatedAt: row?.updatedAt || null,
    };
  });
}

export async function upsertAiToolSetting(
  teacherId: string,
  data: {
    toolKey: string;
    thinking?: "disabled" | "enabled";
    temperature?: number | null;
    systemPromptSuffix?: string | null;
    enableSearch?: boolean;
    strictness?: string | null;
    outputStyle?: string | null;
  },
) {
  if (!AI_TOOL_DEFINITIONS.some((tool) => tool.key === data.toolKey)) {
    throw new Error("AI_TOOL_NOT_FOUND");
  }
  // These legacy fields are retained in storage for migration compatibility, but have no live controls (as are provider and model: lib/ai/text-model.ts decides).
  data.enableSearch = false;
  if (!THINKING_TOOLS.includes(data.toolKey)) data.thinking = "disabled";

  return prisma.aiToolSetting.upsert({
    where: {
      teacherId_toolKey: {
        teacherId,
        toolKey: data.toolKey,
      },
    },
    create: {
      teacherId,
      toolKey: data.toolKey,
      thinking: data.thinking || "disabled",
      temperature: data.temperature ?? null,
      systemPromptSuffix: data.systemPromptSuffix || null,
      enableSearch: data.enableSearch ?? false,
      strictness: data.strictness || null,
      outputStyle: data.outputStyle || null,
    },
    update: {
      thinking: data.thinking || "disabled",
      temperature: data.temperature ?? null,
      systemPromptSuffix: data.systemPromptSuffix || null,
      enableSearch: data.enableSearch ?? false,
      strictness: data.strictness || null,
      outputStyle: data.outputStyle || null,
    },
  });
}

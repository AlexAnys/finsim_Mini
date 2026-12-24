import type { PromptBuilder } from "./types";

export interface SimulationEvaluateOpts {
  taskName: string;
  requirements?: string;
  scenario: string;
  evaluatorPersona?: string;
  strictnessLevel: string;
  rubric: Array<{ id: string; name: string; description?: string; maxPoints: number }>;
  /** transcript 拼成的"理财经理: ... / 客户: ..."字符串（已剥 [MOOD:] 标签 + 30000 字截断） */
  transcriptText: string;
  /** 最终资产配置区块字符串（无配置时传空字符串） */
  finalAllocations: string;
  /** 配置演变快照区块字符串（无快照时传空字符串） */
  snapshotsBlock: string;
}

export const SIMULATION_EVALUATE_PROMPT_VERSION = "v2";

const RULES_BEFORE = `重要评估原则：
1. 对话中的 [MOOD:] 标签反映了客户的真实情绪反应，请将其作为客户满意度的强信号。ANGRY 出现较多说明理财经理沟通存在严重问题。
2. totalScore 必须等于 rubricBreakdown 中所有 score 之和，不得凭空修改。
3. 评语要具体，引用对话中的原文作为依据。
4. 每项 rubric 必须返回 evidence 数组（1-3 条），格式 {studentText, comment}：
   - studentText 必须是 transcript 中"理财经理"（即学生）角色的**精确原句**（逐字引用，不得改写、不得跨行拼接、不得加引号/省略号）。
   - comment 解释这句话如何对应该 rubric 评分。
   - 没有可引用原句时，studentText 设为 ""（空字符串），并在 comment 中说明缺失原因（不影响 score）。
   - 不要引用 [MOOD:...] 标签内的内容，引用时去除 MOOD 部分。`;
const RULES_AFTER = `重要评估原则：
1. totalScore 必须等于 rubricBreakdown 中所有 score 之和，不得凭空修改。
2. 评语要具体，引用对话中的原文作为依据。
3. 每项 rubric 必须返回 evidence 数组（1-3 条），格式 {studentText, comment}：
   - studentText 必须是 transcript 中"理财经理"（即学生）角色的**精确原句**（逐字引用，不得改写、不得跨行拼接、不得加引号/省略号）。
   - comment 解释这句话如何对应该 rubric 评分。
   - 没有可引用原句时，studentText 设为 ""（空字符串），并在 comment 中说明缺失原因；这一项给不给分仍按上面的严格度。`;

export const buildSimulationEvaluatePrompt: PromptBuilder<SimulationEvaluateOpts> = (given) => {
  // 只作测量：任务名末尾「｜甲」用改之前的写法，其余用 #117 的写法；标记不发给 AI
  const before = given.taskName.endsWith("｜甲");
  const opts = {
    ...given,
    taskName: given.taskName.replace(/｜[甲乙]$/, ""),
    snapshotsBlock: before ? given.snapshotsBlock.replace("作为与方案有关的评分维度的判分依据之一", '作为"专业度/方案完整性"维度的判分依据之一') : given.snapshotsBlock,
  };
  const rules = before ? RULES_BEFORE : RULES_AFTER;
  const systemPrompt = `${opts.evaluatorPersona || "你是一位资深的金融教育评估专家。"}

你正在评估一场模拟理财咨询对话。

任务: ${opts.taskName}
${opts.requirements ? `要求: ${opts.requirements}` : ""}
场景: ${opts.scenario}

严格度: ${opts.strictnessLevel}
严格度说明：
- STRICT / VERY_STRICT: 仅在对话中有明确证据支撑时才给分，推断不计分。
- MODERATE: 合理推断可适当给分，但需注明依据。
- LENIENT: 只要方向正确即可给分，鼓励学生参与。

${rules}

评分标准:
${opts.rubric.map((r) => `- ${r.name} (满分${r.maxPoints}分): ${r.description || ""}`).join("\n")}`;

  const userPrompt = `对话记录:\n${opts.transcriptText}\n\n${opts.finalAllocations}${opts.snapshotsBlock}请按照评分标准逐项评估，返回 JSON:
{
  "totalScore": 总分,
  "feedback": "总体评语",
  "rubricBreakdown": [
    {
      "criterionId": "标准ID",
      "score": 得分,
      "maxScore": 满分,
      "comment": "评语",
      "evidence": [
        {"studentText": "理财经理原句（必须逐字摘自上方对话）", "comment": "为何此句对应该 rubric 的得分"}
      ]
    }
  ],
  "conceptTags": ["核心概念1", "核心概念2", "核心概念3"]
}

注意:
- rubricBreakdown 必须包含恰好 ${opts.rubric.length} 项，对应每个评分标准。
- criterionId 使用以下 ID: ${opts.rubric.map((r) => r.id).join(", ")}
- evidence 数组每项 1-3 条；studentText 必须能在上方对话中找到完全相同的子串（包括标点和空格）。
- conceptTags 输出本次答卷涉及的 3-5 个金融教学核心概念标签（如"CAPM""资产配置""风险偏好"等），用于后续班级薄弱点聚合。`;

  return {
    systemPrompt,
    userPrompt,
    version: SIMULATION_EVALUATE_PROMPT_VERSION,
  };
};

/** Unit 9 · evidence 引用 mismatch 时附加到 userPrompt 末尾的重试提示。 */
export function buildEvidenceRetryHint(mismatchedCount: number): string {
  return `\n\n注意：上一轮你引用的 ${mismatchedCount} 条 studentText 在对话记录中找不到对应原句。请仅引用对话记录中"理财经理"角色的逐字原话作为 evidence.studentText（不要改写、不要加引号、不要拼接多句）。若实在没有可引用的原句，studentText 设为 ""。`;
}

/** 学生交了资产配置时，附在对话后面的「最终方案」和「配比变化」两段；没有就是空字符串。 */
export function buildAllocationBlocks(assets?: {
  sections: Array<{ label: string; items: Array<{ label: string; value: number }> }>;
  /** 学生在对话中按「记录当前配比」留下的记录，按时间排 */
  snapshots?: Array<{ turn: number; ts: string; allocations: Array<{ label: string; value: number }> }>;
}): { finalAllocations: string; snapshotsBlock: string } {
  const finalAllocations = assets
    ? `最终资产配置方案（提交时刻）:\n${JSON.stringify({ sections: assets.sections }, null, 2)}\n\n`
    : "";
  const snapshots = assets?.snapshots || [];
  const snapshotsBlock =
    snapshots.length > 0
      ? `资产配置演变（共 ${snapshots.length} 次"记录当前配比"快照）:\n${snapshots
          .map(
            (s) =>
              `[第 ${s.turn} 轮 · ${s.ts}] ${s.allocations
                .map((a) => `${a.label}=${a.value}%`)
                .join(", ")}`
          )
          .join("\n")}\n\n请参考资产配置演变：留意学生在对话中根据客户偏好/顾虑的变化是否调整了配置（积极信号），或反复在风险/保守之间摇摆（潜在问题）。把"是否随对话信息更新配置决策"作为与方案有关的评分维度的判分依据之一。\n\n`
      : "";
  return { finalAllocations, snapshotsBlock };
}

import { scorePercent } from "@/lib/metrics/scores";
import { dimensionAverage } from "@/lib/utils/task-frozen-criteria";

// 任务「数据分析」里的「维度短板排名」。只读统计，不改任何成绩。

export interface DimensionShortfall {
  criterionId: string;
  criterionName: string;
  /** 班级该维度平均得分（扣分前原始分） */
  avgScore: number;
  /** 该维度满分 */
  avgMaxScore: number;
  /** 得分率 %（avgScore / avgMaxScore × 100） */
  scoreRate: number;
  /** 计入均分的提交数 */
  sampleSize: number;
}

export interface ClassDimensionShortfall {
  dimensions: DimensionShortfall[];
  /**
   * coordinator pin（承接 S1 裁定）：班级维度均分用「扣分前原始分」。
   * scoreBasis 机器可读 + basisLabel 人类可读，二者一并透传到 S4 面板，
   * 与 KPI 总均分（扣分后口径）区分，避免引入新矛盾。
   */
  scoreBasis: "raw_pre_penalty";
  basisLabel: string;
}

const RAW_BASIS_LABEL = "维度均分基于扣分前原始分（未计迟交罚分），与扣分后的总均分口径不同";

export interface DimensionSubmissionInput {
  evaluation: unknown;
}

export interface CriterionMeta {
  id: string;
  name: string;
  /** 现在这次发布的满分；没有时用批改里记的满分 */
  maxPoints?: number;
}

/**
 * 班级各维度均分排名（扣分前原始分），得分率升序（短板在前）。
 * 直读 rubricBreakdown 维度分 = 扣分前原始分（与 scope-insights 既有口径一致）。
 */
export function buildClassDimensionShortfall(
  submissions: DimensionSubmissionInput[],
  criteria: CriterionMeta[],
): ClassDimensionShortfall {
  const criterionById = new Map((Array.isArray(criteria) ? criteria : []).filter((c) => c?.id).map((c) => [c.id, c]));

  const scoresById = new Map<string, Array<{ score: number; maxScore: number }>>();
  for (const s of Array.isArray(submissions) ? submissions : []) {
    const evaluation = s?.evaluation;
    if (!evaluation || typeof evaluation !== "object") continue;
    const breakdown = (evaluation as Record<string, unknown>).rubricBreakdown;
    if (!Array.isArray(breakdown)) continue;
    for (const entry of breakdown) {
      if (!entry || typeof entry !== "object") continue;
      const e = entry as Record<string, unknown>;
      const criterionId = typeof e.criterionId === "string" ? e.criterionId : null;
      const score = typeof e.score === "number" ? e.score : null;
      const maxScore = typeof e.maxScore === "number" ? e.maxScore : null;
      // 负分、超过满分这类无效的分不算进均分，也不算进人数，和总成绩同一个规矩
      if (!criterionId || score === null || maxScore === null || scorePercent(score, maxScore) === null) continue;
      scoresById.set(criterionId, [...(scoresById.get(criterionId) ?? []), { score, maxScore }]);
    }
  }

  // 和「各维度得分」同一个算法：每人先算得分率再平均，满分按现在这次发布的
  const dimensions: DimensionShortfall[] = [];
  for (const [criterionId, scores] of scoresById) {
    const criterion = criterionById.get(criterionId);
    const max = criterion?.maxPoints ?? scores[0].maxScore;
    dimensions.push({
      criterionId,
      criterionName: criterion?.name || criterionId,
      avgScore: dimensionAverage(scores, max) ?? 0,
      avgMaxScore: max,
      scoreRate: dimensionAverage(scores, 100) ?? 0,
      sampleSize: scores.length,
    });
  }
  // 短板在前：得分率升序；并列时按维度名稳定排序
  dimensions.sort((a, b) =>
    a.scoreRate !== b.scoreRate
      ? a.scoreRate - b.scoreRate
      : a.criterionName.localeCompare(b.criterionName),
  );

  return { dimensions, scoreBasis: "raw_pre_penalty", basisLabel: RAW_BASIS_LABEL };
}

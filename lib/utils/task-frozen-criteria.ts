import { resolveTaskForRunner } from "@/lib/utils/task-snapshot";

export interface Criterion {
  id: string;
  name: string;
  maxPoints: number;
  description?: string | null;
}

function criteriaOf(value: unknown): Criterion[] {
  const rows = (value as { scoringCriteria?: unknown } | null | undefined)?.scoringCriteria;
  return Array.isArray(rows) ? (rows as Criterion[]).filter((c) => c && typeof c.id === "string") : [];
}

/**
 * 这次发布用的评分维度。以发布时的快照为准：老师后来改过任务，任务里的维度是重新生成的，
 * 编号对不上已有的批改结果，按任务里的算会得到「各维度都是 0 分」。
 */
export function instanceCriteria(instance: { taskSnapshot: unknown; task: object | null }): Criterion[] {
  return criteriaOf(resolveTaskForRunner({ taskSnapshot: instance.taskSnapshot, task: (instance.task ?? {}) as Record<string, unknown> }).task);
}

type Breakdown = { criterionId?: string };

/**
 * 把一份批改结果里的维度编号换成现在这次发布的编号：老师改过发布设置后编号会变，
 * 用交卷时冻结的任务查出那一项叫什么，再按名字对上。对不上的保持原样（那一项已经删掉了）。
 */
export function alignEvaluation(evaluation: unknown, submissionSnapshot: unknown, criteria: readonly Criterion[]): unknown {
  const breakdown = (evaluation as { rubricBreakdown?: unknown } | null | undefined)?.rubricBreakdown;
  if (!Array.isArray(breakdown)) return evaluation;
  const known = new Set(criteria.map((c) => c.id));
  if (breakdown.every((b: Breakdown) => b?.criterionId && known.has(b.criterionId))) return evaluation;
  const old = criteriaOf(submissionSnapshot);
  const names = new Map(old.map((c) => [c.id, c.name]));
  // 有两项同名时分不清是哪一项，不硬对
  const unique = (list: readonly Criterion[], name: string) => list.filter((c) => c.name === name).length === 1;
  const byName = new Map(criteria.filter((c) => unique(criteria, c.name) && unique(old, c.name)).map((c) => [c.name, c.id]));
  return {
    ...(evaluation as object),
    rubricBreakdown: breakdown.map((b: Breakdown) => {
      if (!b?.criterionId || known.has(b.criterionId)) return b;
      const id = byName.get(names.get(b.criterionId) ?? "");
      return id ? { ...b, criterionId: id } : b;
    }),
  };
}

/**
 * 一个维度的班级均分，按现在这次发布的满分折算：老师把某一项从 20 分改成 10 分后，
 * 旧批改的 18/20 要先算成 90%，再折成 9 分，直接平均会出现「17/10」。没有数据返回 null。
 */
export function dimensionAverage(scores: ReadonlyArray<{ score: number; maxScore: number }>, maxPoints: number): number | null {
  const rates = scores.filter((s) => s.maxScore > 0).map((s) => s.score / s.maxScore);
  if (rates.length === 0) return null;
  return Math.round((rates.reduce((sum, rate) => sum + rate, 0) / rates.length) * maxPoints * 10) / 10;
}

/** 旧批改里有、现在这次发布已经没有的维度：给个看得懂的名字，不显示一串编号 */
export function retiredCriteria(submissionSnapshots: readonly unknown[], criteria: readonly Criterion[]): Criterion[] {
  const known = new Set(criteria.map((c) => c.id));
  return submissionSnapshots.flatMap(criteriaOf).filter((c) => !known.has(c.id)).map((c) => ({ ...c, name: `${c.name}（已去掉的维度）` }));
}

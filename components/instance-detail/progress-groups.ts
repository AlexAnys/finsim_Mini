// 教师任务页「按处理进度分组」（TEACH-B）的纯逻辑：分组、待处理摘要、公布范围。
// 分组只读提交现有的状态，不改公布条件：能公布的仍只有「已出分、不待复核、还没公布」的提交，
// 服务端 batchReleaseSubmissions 会再按同样条件过滤一次。

import type { NormalizedSubmission } from "./submissions-utils";

export type ProgressGroupKey = "unscored" | "review" | "releasable" | "released";

export const PROGRESS_GROUPS: Array<{ key: ProgressGroupKey; label: string; hint: string }> = [
  { key: "unscored", label: "未出分", hint: "AI 还在批改、排队、批改失败，或你撤销了批改；出分后自动移到右边" },
  { key: "review", label: "需复核", hint: "AI 先不给分，你复核评分后才能公布" },
  { key: "releasable", label: "可公布", hint: "已出分，学生还看不到" },
  { key: "released", label: "已公布", hint: "学生已能看到分数和评语" },
];

/** 批量公布接口一次最多 500 份 */
export const RELEASE_BATCH_LIMIT = 500;

/**
 * 一份提交现在在哪一组：
 * - 已公布：学生已能看到（就算历史上带过复核原因，也已经发出去了，只能撤回）
 * - 未出分：排队、AI 批改中、批改失败（批改中的不再重复批改）
 * - 需复核：已出分但带复核原因，AI 先不给分、不能公布
 * - 可公布：已出分、不待复核、还没公布
 */
export function progressGroupOf(row: Pick<NormalizedSubmission, "status" | "analysisStatus" | "reviewReason">): ProgressGroupKey {
  if (row.analysisStatus === "released") return "released";
  if (row.status !== "graded") return "unscored";
  if (row.reviewReason) return "review";
  return "releasable";
}

export function groupSubmissions<T extends Pick<NormalizedSubmission, "status" | "analysisStatus" | "reviewReason">>(rows: readonly T[]) {
  const groups: Record<ProgressGroupKey, T[]> = { unscored: [], review: [], releasable: [], released: [] };
  for (const row of rows) groups[progressGroupOf(row)].push(row);
  return groups;
}

/** 这份能不能现在公布：和服务端公布条件一致 */
export function isReleasable(row: Pick<NormalizedSubmission, "status" | "analysisStatus" | "reviewReason">): boolean {
  return row.status === "graded" && row.analysisStatus === "analyzed_unreleased" && !row.reviewReason;
}

/** 老师现在能动手批改的（批改中的交给 AI，不重复批改） */
export function isGradableNow(row: Pick<NormalizedSubmission, "status">): boolean {
  return row.status === "submitted" || row.status === "failed";
}

export interface ReleasePlan {
  /** 要公布的提交 id：只取传进来的这些行里现在能公布的 */
  ids: string[];
  /** 可公布但不会自动公布的份数（老师撤回过公布，或以前撤销批改时留下了同样的标记）：不随本组一起公布，要逐份公布 */
  heldBack: number;
  /** 涉及的学生（按姓名排序、去重） */
  students: Array<{ id: string; name: string }>;
  /** 按接口上限切好的批次 */
  batches: string[][];
}

/**
 * 「公布本组 N 份」的公布范围：只取当前看得到的「可公布」行（搜索筛选后的），
 * 再按公布条件过滤一遍，已公布、需复核、未出分的一律不带上；
 * 带「不自动公布」标记的也不带上（和仪表盘「待公布」一致），要公布就逐份点。
 */
export function buildReleasePlan(rows: readonly NormalizedSubmission[]): ReleasePlan {
  const seen = new Set<string>();
  let heldBack = 0;
  const picked = rows.filter((r) => {
    if (!isReleasable(r) || seen.has(r.id)) return false;
    seen.add(r.id);
    if (r.releaseSuppressed) {
      heldBack++;
      return false;
    }
    return true;
  });
  const ids = picked.map((r) => r.id);
  const byStudent = new Map<string, string>();
  for (const r of picked) byStudent.set(r.studentId, r.studentName);
  const students = Array.from(byStudent, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  const batches: string[][] = [];
  for (let i = 0; i < ids.length; i += RELEASE_BATCH_LIMIT) batches.push(ids.slice(i, i + RELEASE_BATCH_LIMIT));
  return { ids, heldBack, students, batches };
}

export interface ProgressSummary {
  counts: Record<ProgressGroupKey, number>;
  /** 未出分里各是什么情况 */
  unscored: { queued: number; withdrawn: number; grading: number; failed: number };
  /** 需复核的原因（去重，按出现次数从多到少） */
  reviewReasons: Array<{ reason: string; count: number }>;
  /** 需复核的学生（去重，按姓名排序） */
  reviewStudents: Array<{ id: string; name: string }>;
  /** 可公布里不会自动公布、也不随「公布本组」发出的份数：要老师逐份点公布 */
  heldBack: number;
  /** 还没处理完的份数（未出分 + 需复核 + 可公布） */
  open: number;
  /** 交了的学生数（多次提交算一人） */
  submittedStudents: number;
  /** 还没交的学生；拿不到名单（比如按分组布置）时为 null */
  missing: Array<{ id: string; name: string }> | null;
}

export function summarizeProgress(
  rows: readonly NormalizedSubmission[],
  members: ReadonlyArray<{ id: string; name: string }> | null,
): ProgressSummary {
  const groups = groupSubmissions(rows);
  const counts = {
    unscored: groups.unscored.length,
    review: groups.review.length,
    releasable: groups.releasable.length,
    released: groups.released.length,
  };
  const unscored = { queued: 0, withdrawn: 0, grading: 0, failed: 0 };
  for (const r of groups.unscored) {
    if (r.status === "grading") unscored.grading++;
    else if (r.status === "failed") unscored.failed++;
    else if (r.gradeWithdrawn) unscored.withdrawn++;
    else unscored.queued++;
  }
  const reasonCount = new Map<string, number>();
  for (const r of groups.review) {
    const reason = (r.reviewReason ?? "").trim() || "需要老师复核";
    reasonCount.set(reason, (reasonCount.get(reason) ?? 0) + 1);
  }
  const reviewReasons = Array.from(reasonCount, ([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
  const reviewMap = new Map<string, string>();
  for (const r of groups.review) reviewMap.set(r.studentId, r.studentName);
  const reviewStudents = Array.from(reviewMap, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  const submitters = new Set(rows.map((r) => r.studentId));
  const missing = members ? members.filter((m) => !submitters.has(m.id)) : null;
  return {
    counts,
    unscored,
    reviewReasons,
    reviewStudents,
    heldBack: groups.releasable.filter((r) => r.releaseSuppressed).length,
    open: counts.unscored + counts.review + counts.releasable,
    submittedStudents: submitters.size,
    missing,
  };
}

/** 「N 份不会自动公布」这句话各处用同一个说法 */
export function heldBackNote(count: number): string {
  return `${count} 份不会自动公布，要逐份点「公布」`;
}

/** 这几份为什么不会自动公布（鼠标停留时的解释） */
export const HELD_BACK_REASON = "撤回过公布，或以前撤销批改后重新出分的：不会自动公布，也不随批量公布发出，要单独点「公布」学生才看得到";

/**
 * 「撤销批改」确认框里说清重新出分后学生什么时候看得到：
 * 按这个任务的公布方式走；这份带「不自动公布」标记的，重新出分后仍要老师自己公布。
 */
export function describeUngradeEffect(args: {
  releaseMode: "auto" | "manual" | null | undefined;
  autoReleaseAt: string | null | undefined;
  heldBack: boolean;
  now?: Date;
}): string {
  const base = "撤销后这次评分作废，提交回到待批改，学生回到「等待公布」、看不到分数。学生的作答，和现在的评语、分项得分都会保留。";
  if (args.heldBack) {
    return `${base}这份撤回过公布（或以前撤销过批改）：重新出分后仍不会自动公布，要你单独点「公布」学生才看得到。`;
  }
  if (args.releaseMode !== "auto") {
    return `${base}重新出分后按这个任务的公布方式处理：这个任务是手动公布，要你点「公布」学生才看得到。`;
  }
  const at = args.autoReleaseAt ? new Date(args.autoReleaseAt) : null;
  if (at && at.getTime() > (args.now ?? new Date()).getTime()) {
    const when = at.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    return `${base}重新出分后按这个任务的公布方式处理：这个任务定在 ${when} 自动公布，到时间学生就能看到新的分数和评语。`;
  }
  return `${base}重新出分后按这个任务的公布方式处理：这个任务是自动公布，AI 批完或你打完分，学生很快就能看到新的分数和评语（需要你复核的除外）。`;
}

/** 顶部一句话说明还有什么没处理完、为什么 */
export function describeOpenWork(summary: ProgressSummary): string {
  const { counts, unscored } = summary;
  if (counts.unscored + counts.review + counts.releasable + counts.released === 0) return "还没有学生交作业。";
  if (summary.open === 0) return `已全部处理完：${counts.released} 份都已公布。`;
  const parts: string[] = [];
  if (counts.unscored > 0) {
    const why: string[] = [];
    if (unscored.queued > 0) why.push(`${unscored.queued} 份排队等批改`);
    if (unscored.withdrawn > 0) why.push(`${unscored.withdrawn} 份撤销了批改，等你重新评分`);
    if (unscored.grading > 0) why.push(`${unscored.grading} 份 AI 正在批改`);
    if (unscored.failed > 0) why.push(`${unscored.failed} 份批改失败，需要你重试或手动批改`);
    parts.push(`${counts.unscored} 份还没出分（${why.join("，")}）`);
  }
  if (counts.review > 0) parts.push(`${counts.review} 份需要你复核后才能公布`);
  if (counts.releasable > 0) {
    parts.push(`${counts.releasable} 份已出分、等你公布${summary.heldBack > 0 ? `（其中 ${heldBackNote(summary.heldBack)}）` : ""}`);
  }
  return `还有 ${summary.open} 份没处理完：${parts.join("；")}。`;
}

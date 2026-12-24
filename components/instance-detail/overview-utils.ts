import { scorePercent, submittedStudentCount } from "@/lib/metrics/scores";

/** 数不知道时为 null（名单没取全、按分组布置拿不到指派人数、提交列表没加载出来），不拿别的数顶替 */
export interface OverviewStats {
  assigned: number | null;
  submitted: number | null;
  grading: number | null;
  graded: number | null;
  /** 交了但还没分数、AI 也不会再批的学生数（批改失败、需复核、撤销了批改），要老师处理 */
  needTeacher?: number;
  /** 按份数算的待办，和上方「处理进度」面板同一口径 */
  work?: { failed: number; review: number; withdrawn: number; running: number };
}

type OverviewRow = { studentId: string; status: string; score?: number | null; maxScore?: number | null; reviewReason?: string | null; analysisStatus?: string; gradeWithdrawn?: boolean };

/** AI 正在批或排着队，批完会自动出分；老师撤销了批改的不算，AI 不会再批它 */
export function isAiGrading(row: Pick<OverviewRow, "status" | "gradeWithdrawn">): boolean {
  return (row.status === "grading" || row.status === "submitted") && !row.gradeWithdrawn;
}

/**
 * 任务页顶部漏斗的几个数，都按学生人数算（同一人交多次算一人），和班级人数能直接比。
 * 知道名单时只算名单里的人：交完又离开班级的不算，到交率不会超过 100%。
 * 同一人有好几份时：有一份有分数就算已出分；没有的，有一份还在批就算批改中；剩下的要老师处理（批改失败、需复核、撤销了批改）。
 * 「需要你处理」另按份数算：重做的那份还没批，也是一件事。
 */
export function overviewStats(
  rows: readonly OverviewRow[],
  members: ReadonlyArray<{ id: string }> | null,
): OverviewStats {
  const ids = members && new Set(members.map((m) => m.id));
  const counted = ids ? rows.filter((row) => ids.has(row.studentId)) : rows;
  const byStudent = new Map<string, OverviewRow[]>();
  for (const row of counted) byStudent.set(row.studentId, [...(byStudent.get(row.studentId) ?? []), row]);
  let graded = 0;
  let grading = 0;
  let needTeacher = 0;
  for (const own of byStudent.values()) {
    if (own.some((row) => row.status === "graded" && scorePercent(row.score ?? null, row.maxScore ?? null) !== null)) graded++;
    else if (own.some(isAiGrading)) grading++;
    else needTeacher++;
  }
  return {
    assigned: members ? members.length : null,
    submitted: submittedStudentCount(counted), grading, graded, needTeacher,
    work: {
      failed: rows.filter((row) => row.status === "failed").length,
      review: rows.filter((row) => row.status === "graded" && row.reviewReason && row.analysisStatus !== "released").length,
      withdrawn: rows.filter((row) => row.gradeWithdrawn).length,
      running: rows.filter(isAiGrading).length,
    },
  };
}

export interface FunnelEntry {
  key: "assigned" | "submitted" | "grading" | "graded";
  label: string;
  value: number | null;
  sub: string;
  pct: number;
  barClass: string;
}

export function pctLabel(v: number): string {
  if (!isFinite(v) || isNaN(v)) return "0%";
  return `${Math.round(v * 100)}%`;
}

export function buildFunnel(stats: OverviewStats): FunnelEntry[] {
  const { assigned, submitted, grading, graded, needTeacher = 0 } = stats;
  const denomAssigned = assigned !== null && assigned > 0 ? assigned : 1;
  const denomSubmitted = submitted !== null && submitted > 0 ? submitted : 1;
  const subRate = assigned !== null && submitted !== null ? submitted / denomAssigned : null;
  const gradingRate = assigned !== null && grading !== null ? grading / denomAssigned : null;
  const gradedRate = submitted !== null && graded !== null ? graded / denomSubmitted : null;
  const loadFailed = submitted === null;

  return [
    {
      key: "assigned",
      label: "已指派",
      value: assigned,
      sub: assigned === null ? "指派人数未知" : "班级全员",
      pct: assigned === null ? 0 : 1,
      barClass: "bg-ink-4",
    },
    {
      key: "submitted",
      label: "已提交",
      value: submitted,
      sub: loadFailed ? "提交列表没加载出来" : subRate === null ? "到交率未知" : `${pctLabel(subRate)} 到交率`,
      pct: subRate ?? 0,
      barClass: "bg-brand",
    },
    {
      key: "grading",
      label: "批改中",
      value: grading,
      sub: loadFailed ? "提交列表没加载出来" : needTeacher > 0 ? `另有 ${needTeacher} 人还没出分，要你处理` : "AI 正在批改",
      pct: gradingRate ?? 0,
      barClass: "bg-warn",
    },
    {
      key: "graded",
      label: "已出分",
      value: graded,
      sub: loadFailed ? "提交列表没加载出来" : `${pctLabel(gradedRate ?? 0)} 完成批改`,
      pct: gradedRate ?? 0,
      barClass: "bg-success",
    },
  ];
}

export type CountdownTone = "danger" | "warn" | "ink";

export interface CountdownResult {
  text: string;
  tone: CountdownTone;
}

export function formatCountdown(dueIso: string, now: number = Date.now()): CountdownResult {
  const due = new Date(dueIso).getTime();
  if (isNaN(due)) return { text: "-", tone: "ink" };
  const diff = due - now;
  if (diff < 0) return { text: "已截止", tone: "danger" };
  const totalHours = diff / 3600000;
  if (totalHours < 24) {
    const h = Math.floor(totalHours);
    const m = Math.floor((totalHours - h) * 60);
    return { text: `剩余 ${h} 小时 ${m} 分钟`, tone: "warn" };
  }
  const days = Math.floor(totalHours / 24);
  if (days < 3) return { text: `剩余 ${days} 天`, tone: "warn" };
  return { text: `剩余 ${days} 天`, tone: "ink" };
}

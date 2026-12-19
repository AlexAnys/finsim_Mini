/** 数不知道时为 null（名单没取全、按分组布置拿不到指派人数、提交列表没加载出来），不拿别的数顶替 */
export interface OverviewStats {
  assigned: number | null;
  submitted: number | null;
  grading: number | null;
  graded: number | null;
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
  const { assigned, submitted, grading, graded } = stats;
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
      sub: loadFailed ? "提交列表没加载出来" : "AI + 教师流转中",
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

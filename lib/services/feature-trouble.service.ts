import { prisma } from "@/lib/db/prisma";
import { ownerName } from "@/lib/features/api-owners";
import { getCatalogFeature, type FeatureTier } from "@/lib/features/catalog";
import { classifyFailure, detectIncidents, failureSignature, functionRule, loadOutcomes, MAX_FAILURE_ROWS, metaOf, natureOf, ownerRule, type FailureReason, type Outcome } from "@/lib/services/feature-health.service";
import { BLOCKED_ACTION } from "@/lib/services/server-failure-log";
import { getUsageReport, type FeatureUsageRow, type UsageReport } from "@/lib/services/usage-report.service";

/**
 * 出过事的功能，是坏了修一下就好，还是设计本身有问题（负责人 2026-12-22：先看设计是否合理、问题出在哪、要不要留、要不要升级）。
 *
 * 把三样东西放在一起看：失败记录、用户被同一个提示挡住的次数、有多少人在用。给出「修 / 改设计 / 考虑去掉」的建议和依据；
 * 只是建议，留、改、去掉由负责人定。给管理员「功能使用」页和两周一次的功能评审用，不进公开的问题单。
 */
export type TroubleAdvice = "fix" | "redesign" | "drop" | "not_ours";

export interface FeatureTroubleRow {
  key: string;
  name: string;
  /** 不在功能目录里的（登录、交卷、统计数字）为 null，它们都不能去掉 */
  tier: FeatureTier | null;
  /** 出过几次事（按开单的规则，中间恢复过才算下一次）；own 是我们自己的原因，不是 AI 服务或账号 */
  incidents: number;
  ownIncidents: number;
  failures: number;
  reasons: Array<{ reason: FailureReason; signature: string; count: number }>;
  /** 挡住人最多的提示 */
  blocked: Array<{ code: string; count: number }>;
  used: { student: number; teacher: number; returning: number };
  /** 有人试过：失败了或者被提示挡住了，所以没用成 */
  tried: boolean;
  advice: TroubleAdvice;
  because: string[];
}

/** 我们自己的原因反复出事这么多次，就不再当成「修一下就好」；.github/scripts/feature_watch_notify.py 用同一个数 */
export const DESIGN_INCIDENTS = 3;
/** 同一个提示挡住人这么多次，说明做法或说法可能有问题 */
export const DESIGN_BLOCKED = 10;
/**
 * 有人在用的，出了问题先修、先优化，不因为用的人少就建议去掉（两周功能评审的取舍标准）。
 * 只有普通功能会建议去掉，而且要两周没有一个学生或老师用过、也没人试过（一直坏着就没人用得成）：核心功能要留着，试做功能有自己的评审。
 */
const DROP_MIN_DAYS = 14;
/** AI 调用一条条取出来算，时间太长会拖慢服务器 */
const MAX_DAYS = 30;
const DAY_MS = 24 * 60 * 60_000;

/** feature-health 里按 AI 用途分的功能，对应到功能目录 */
const CATALOG_KEY: Record<string, string> = {
  chat: "simulation", grading: "grading", buddy: "study_buddy", task_draft: "ai_task_draft",
  import: "course_context", prep_tools: "ai_prep_tools", insights: "analytics_insights",
};

/** 接口和页面出错没有成功记录可比：安静了一天再出现，算下一次 */
function episodes(outcomes: Outcome[]): Outcome[][] {
  if (outcomes.some((o) => o.ok)) return [outcomes];
  const groups: Outcome[][] = [];
  for (const outcome of [...outcomes].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const last = groups.at(-1);
    if (last && outcome.at.getTime() - last[last.length - 1].at.getTime() < DAY_MS) last.push(outcome);
    else groups.push([outcome]);
  }
  return groups;
}

function topReason(failures: Outcome[]): FailureReason {
  const counts = new Map<FailureReason, number>();
  for (const f of failures) counts.set(classifyFailure(f.error ?? ""), (counts.get(classifyFailure(f.error ?? "")) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0][0];
}

export function adviseOn(
  row: Pick<FeatureTroubleRow, "tier" | "ownIncidents" | "blocked" | "used" | "tried">,
  days: number,
): Pick<FeatureTroubleRow, "advice" | "because"> {
  const because: string[] = [];
  const people = row.used.student + row.used.teacher;
  if (row.ownIncidents > 0) because.push(`近 ${days} 天因为我们自己的原因出过 ${row.ownIncidents} 次事`);
  const stuck = row.blocked[0];
  if (stuck && stuck.count >= DESIGN_BLOCKED) because.push(`同一个提示挡住人 ${stuck.count} 次`);
  if (row.tier) because.push(people === 0 ? (row.tried ? "没有学生和老师用成过，但有人试过" : "没有学生和老师用过") : `学生 ${row.used.student} 人、老师 ${row.used.teacher} 人用过，${row.used.returning} 人不止用了一天`);

  if (row.tier === "standard" && days >= DROP_MIN_DAYS && people === 0 && !row.tried) return { advice: "drop", because };
  if (row.ownIncidents >= DESIGN_INCIDENTS || (stuck && stuck.count >= DESIGN_BLOCKED)) return { advice: "redesign", because };
  if (row.ownIncidents > 0) return { advice: "fix", because };
  return { advice: "not_ours", because: ["失败都来自 AI 服务或账号，不是功能自己的问题", ...because] };
}

export async function getFeatureTrouble(options: { features: readonly FeatureUsageRow[]; days: number; now: Date }): Promise<FeatureTroubleRow[]> {
  const days = Math.min(options.days, MAX_DAYS);
  const since = new Date(options.now.getTime() - days * DAY_MS);
  const [{ byFunction, byJob, byOwner }, blockedRows] = await Promise.all([
    loadOutcomes(since),
    prisma.usageEvent.findMany({ where: { action: BLOCKED_ACTION, createdAt: { gte: since } }, select: { feature: true, metadata: true }, orderBy: { createdAt: "desc" }, take: MAX_FAILURE_ROWS }),
  ]);

  type Acc = { incidents: number; own: number; failures: Outcome[]; blocked: Map<string, number> };
  const acc = new Map<string, Acc>();
  const at = (key: string) => acc.get(key) ?? acc.set(key, { incidents: 0, own: 0, failures: [], blocked: new Map() }).get(key)!;
  const count = (key: string, rule: Parameters<typeof detectIncidents>[2], outcomes: Outcome[]) => {
    const entry = at(key);
    for (const episode of episodes(outcomes)) {
      for (const incident of detectIncidents(episode, options.now, rule)) {
        entry.incidents++;
        if (natureOf(topReason(incident.failures)) === "ours") entry.own++;
      }
    }
    entry.failures.push(...outcomes.filter((o) => !o.ok));
  };
  for (const [key, outcomes] of [...byFunction, ...byJob]) count(CATALOG_KEY[key] ?? key, functionRule(key), outcomes);
  for (const [key, outcomes] of byOwner) count(key, ownerRule(key), outcomes);
  for (const row of blockedRows) {
    const code = String(metaOf(row.metadata).code ?? "");
    const { blocked } = at(row.feature);
    blocked.set(code, (blocked.get(code) ?? 0) + 1);
  }

  const rows: FeatureTroubleRow[] = [];
  for (const [key, entry] of acc) {
    const blocked = [...entry.blocked].map(([code, n]) => ({ code, count: n })).sort((a, b) => b.count - a.count).slice(0, 3);
    // 偶尔失败一两次、被提示挡一下都很正常，不列
    if (entry.incidents === 0 && (blocked[0]?.count ?? 0) < DESIGN_BLOCKED) continue;
    const reasons = new Map<string, FeatureTroubleRow["reasons"][number]>();
    for (const { error = "" } of entry.failures) {
      const reason = classifyFailure(error);
      const signature = failureSignature(error);
      const row = reasons.get(`${reason}|${signature}`) ?? { reason, signature, count: 0 };
      row.count++;
      reasons.set(`${reason}|${signature}`, row);
    }
    const usage = options.features.find((f) => f.key === key);
    const base = {
      key,
      name: ownerName(key),
      tier: getCatalogFeature(key)?.tier ?? null,
      incidents: entry.incidents,
      ownIncidents: entry.own,
      failures: entry.failures.length,
      reasons: [...reasons.values()].sort((a, b) => b.count - a.count).slice(0, 3),
      blocked,
      used: { student: usage?.people.student ?? 0, teacher: usage?.people.teacher ?? 0, returning: usage?.returning ?? 0 },
      // 被提示挡住的、接口没写是谁调的，也是有人在用；只有定时任务是后台自己跑的
      tried: blocked.length > 0 || entry.failures.some((f) => f.who || (f.route && !f.route.startsWith("/api/cron/"))),
    };
    rows.push({ ...base, ...adviseOn(base, days) });
  }
  const order: TroubleAdvice[] = ["redesign", "drop", "fix", "not_ours"];
  return rows.sort((a, b) => order.indexOf(a.advice) - order.indexOf(b.advice) || b.ownIncidents - a.ownIncidents || b.failures - a.failures);
}

export interface FeatureReview extends UsageReport {
  /** 出过事的功能，附修、改设计还是考虑去掉的建议；最多看最近 30 天 */
  trouble: FeatureTroubleRow[];
}

/** 使用数据加上出过事的功能，给「功能使用」页和功能评审 */
export async function getFeatureReview(options: { days?: number; now?: Date } = {}): Promise<FeatureReview> {
  const report = await getUsageReport(options);
  const trouble = await getFeatureTrouble({ features: report.features, days: report.days, now: new Date(report.until) });
  return { ...report, trouble };
}

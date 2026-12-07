import { prisma } from "@/lib/db/prisma";
import {
  AI_USE_LABEL,
  FEATURE_CATALOG,
  getCatalogFeature,
  resolveFeatureByPath,
  type FeatureArea,
  type FeatureTier,
} from "@/lib/features/catalog";
import type { AIFeature } from "@/lib/types";

/**
 * 功能使用汇总：给管理员「功能使用」页和两周一次的功能评审用。
 *
 * 只出人数和次数，不出姓名（看具体是谁用的走 summarizeUsage，只有管理员能调）。
 * - 使用人数：这段时间里记过这个功能任何动作的人，按记录当时的角色分。
 * - 打开次数：同一人 30 分钟内重复打开只算一次（见 usage-tracking.service）。
 * - AI 调用：按 AI 用途（AiRun.feature）汇总，一个用途可能被几个功能共用，所以单列一张表。
 * - 反馈：按反馈提交时所在页面认出功能，页面里的标签和弹窗归到所在页面的功能。
 */

export interface FeatureUsageRow {
  key: string;
  name: string;
  area: FeatureArea;
  tier: FeatureTier;
  usedWhen: string;
  flag: string | null;
  people: { student: number; teacher: number; admin: number; total: number };
  opens: number;
  actions: Record<string, number>;
  actionLabels: Record<string, string>;
  lastAt: string | null;
  feedback: number;
}

export interface AiUsageRow {
  feature: string;
  label: string;
  usedBy: string[];
  calls: number;
  failed: number;
  people: number;
  costUSD: number;
}

export interface UsageReport {
  since: string;
  until: string;
  days: number;
  totals: { people: { student: number; teacher: number; admin: number }; events: number; aiCalls: number; aiCostUSD: number; feedback: number };
  features: FeatureUsageRow[];
  ai: AiUsageRow[];
  /** 记录里有、目录里已经没有的功能（改名或删掉后的旧记录） */
  unknownFeatures: Array<{ feature: string; events: number }>;
}


const DAY_MS = 24 * 60 * 60 * 1000;

function pathOf(pageUrl: string): string | null {
  try {
    return new URL(pageUrl, "http://local").pathname;
  } catch {
    return null;
  }
}

export async function getUsageReport(options: { days?: number; now?: Date } = {}): Promise<UsageReport> {
  const days = options.days ?? 14;
  const until = options.now ?? new Date();
  const since = new Date(until.getTime() - days * DAY_MS);
  const range = { gte: since, lte: until };

  const [events, aiByStatus, aiByUser, feedbacks] = await Promise.all([
    prisma.usageEvent.groupBy({
      by: ["feature", "action", "role", "userId"],
      where: { createdAt: range },
      _count: { _all: true },
      _max: { createdAt: true },
    }),
    prisma.aiRun.groupBy({
      by: ["feature", "status"],
      where: { createdAt: range },
      _count: { _all: true },
      _sum: { costEstUSD: true },
    }),
    prisma.aiRun.groupBy({ by: ["feature", "userId"], where: { createdAt: range } }),
    prisma.feedback.findMany({ where: { createdAt: range }, select: { pageUrl: true, userRole: true } }),
  ]);

  type Acc = { people: Record<string, Set<string>>; opens: number; actions: Record<string, number>; lastAt: Date | null };
  const acc = new Map<string, Acc>();
  const activePeople: Record<string, Set<string>> = { student: new Set(), teacher: new Set(), admin: new Set() };
  const unknown = new Map<string, number>();
  let totalEvents = 0;
  for (const row of events) {
    const count = row._count._all;
    totalEvents += count;
    if (!getCatalogFeature(row.feature)) {
      unknown.set(row.feature, (unknown.get(row.feature) ?? 0) + count);
      continue;
    }
    const entry = acc.get(row.feature) ?? { people: {}, opens: 0, actions: {}, lastAt: null };
    const role = row.role ?? "unknown";
    if (row.userId) {
      (entry.people[role] ??= new Set()).add(row.userId);
      activePeople[role]?.add(row.userId);
    }
    if (row.action === "open") entry.opens += count;
    else entry.actions[row.action] = (entry.actions[row.action] ?? 0) + count;
    const last = row._max.createdAt;
    if (last && (!entry.lastAt || last > entry.lastAt)) entry.lastAt = last;
    acc.set(row.feature, entry);
  }

  const feedbackByFeature = new Map<string, number>();
  for (const fb of feedbacks) {
    const path = pathOf(fb.pageUrl);
    const def = path ? resolveFeatureByPath(path, fb.userRole) : undefined;
    if (def) feedbackByFeature.set(def.key, (feedbackByFeature.get(def.key) ?? 0) + 1);
  }

  const features: FeatureUsageRow[] = FEATURE_CATALOG.map((def) => {
    const entry = acc.get(def.key);
    const count = (role: string) => entry?.people[role]?.size ?? 0;
    const people = { student: count("student"), teacher: count("teacher"), admin: count("admin"), total: 0 };
    people.total = new Set(Object.values(entry?.people ?? {}).flatMap((s) => [...s])).size;
    return {
      key: def.key,
      name: def.name,
      area: def.area,
      tier: def.tier,
      usedWhen: def.usedWhen,
      flag: def.flag ?? null,
      people,
      opens: entry?.opens ?? 0,
      actions: entry?.actions ?? {},
      actionLabels: { ...(def.actions ?? {}) },
      lastAt: entry?.lastAt ? entry.lastAt.toISOString() : null,
      feedback: feedbackByFeature.get(def.key) ?? 0,
    };
  });

  const aiAcc = new Map<string, { calls: number; failed: number; cost: number; people: number }>();
  for (const row of aiByStatus) {
    const entry = aiAcc.get(row.feature) ?? { calls: 0, failed: 0, cost: 0, people: 0 };
    entry.calls += row._count._all;
    if (row.status === "failed") entry.failed += row._count._all;
    entry.cost += Number(row._sum.costEstUSD ?? 0);
    aiAcc.set(row.feature, entry);
  }
  for (const row of aiByUser) {
    const entry = aiAcc.get(row.feature);
    if (entry) entry.people += 1;
  }
  const ai: AiUsageRow[] = [...aiAcc.entries()]
    .map(([feature, v]) => ({
      feature,
      label: AI_USE_LABEL[feature as AIFeature] ?? feature,
      usedBy: FEATURE_CATALOG.filter((f) => (f.ai as readonly string[] | undefined)?.includes(feature)).map((f) => f.name),
      calls: v.calls,
      failed: v.failed,
      people: v.people,
      costUSD: Math.round(v.cost * 10_000) / 10_000,
    }))
    .sort((a, b) => b.calls - a.calls);

  return {
    since: since.toISOString(),
    until: until.toISOString(),
    days,
    totals: {
      people: {
        student: activePeople.student.size,
        teacher: activePeople.teacher.size,
        admin: activePeople.admin.size,
      },
      events: totalEvents,
      aiCalls: ai.reduce((n, r) => n + r.calls, 0),
      aiCostUSD: Math.round(ai.reduce((n, r) => n + r.costUSD, 0) * 10_000) / 10_000,
      feedback: feedbacks.length,
    },
    features,
    ai,
    unknownFeatures: [...unknown.entries()].map(([feature, n]) => ({ feature, events: n })),
  };
}

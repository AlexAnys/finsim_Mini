import { prisma } from "@/lib/db/prisma";
import { isServerAction } from "@/lib/features/registry";
import { isCatalogAction } from "@/lib/features/catalog";
import { NOT_USAGE_ACTIONS } from "@/lib/services/server-failure-log";

/**
 * 功能使用记录。
 *
 * - 写入失败不阻塞主流程：使用记录是参考数据，不能让学生交不上作业。
 * - feature / action 必须在 lib/features/registry.ts（试做功能）或 lib/features/catalog.ts（功能目录）
 *   登记过，未登记的直接丢弃并打日志，避免各处随手写出拼写不一的 action，日后统计对不上。
 * - 浏览器上报走 usage-client.service.ts 的 recordClientUsage，先过角色、开关和频率检查。
 */
export interface RecordUsageInput {
  feature: string;
  action: string;
  userId?: string | null;
  role?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown> | null;
}

const MAX_METADATA_CHARS = 2000;

export async function recordUsage(input: RecordUsageInput): Promise<boolean> {
  if (!isServerAction(input.feature, input.action) && !isCatalogAction(input.feature, input.action)) {
    console.warn(`[usage] 未登记的使用记录被丢弃: ${input.feature}/${input.action}`);
    return false;
  }
  let metadata = input.metadata ?? undefined;
  if (metadata && JSON.stringify(metadata).length > MAX_METADATA_CHARS) {
    metadata = { truncated: true };
  }
  try {
    await prisma.usageEvent.create({
      data: {
        feature: input.feature,
        action: input.action,
        userId: input.userId ?? undefined,
        role: input.role ?? undefined,
        targetType: input.targetType ?? undefined,
        targetId: input.targetId ?? undefined,
        metadata: metadata as object | undefined,
      },
    });
    return true;
  } catch (error) {
    console.error("[usage] 使用记录写入失败:", error);
    return false;
  }
}

export interface UsageUserSummary {
  userId: string | null;
  name: string | null;
  email: string | null;
  role: string | null;
  total: number;
  actions: Record<string, number>;
  lastAt: string | null;
}

export interface UsageSummary {
  feature: string;
  since: string;
  totalEvents: number;
  users: UsageUserSummary[];
}

/** 某个功能在一段时间内按人、按动作的使用次数，供管理员页和推广/收回判断使用。 */
export async function summarizeUsage(
  feature: string,
  options: { since?: Date } = {},
): Promise<UsageSummary> {
  const since = options.since ?? new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const rows = await prisma.usageEvent.groupBy({
    by: ["userId", "role", "action"],
    // 失败和被挡住也存在这张表里，不算「用过」
    where: { feature, action: { notIn: [...NOT_USAGE_ACTIONS] }, createdAt: { gte: since } },
    _count: { _all: true },
    _max: { createdAt: true },
  });

  const byUser = new Map<string | null, UsageUserSummary>();
  let totalEvents = 0;
  for (const row of rows) {
    const key = row.userId ?? null;
    const count = row._count._all;
    totalEvents += count;
    const entry =
      byUser.get(key) ??
      { userId: key, name: null, email: null, role: null, total: 0, actions: {}, lastAt: null };
    entry.total += count;
    entry.actions[row.action] = (entry.actions[row.action] ?? 0) + count;
    const last = row._max.createdAt ? row._max.createdAt.toISOString() : null;
    if (last && (!entry.lastAt || last > entry.lastAt)) {
      entry.lastAt = last;
      // 角色取使用当时记下的（最近一次），不取账号现在的角色
      entry.role = row.role ?? entry.role;
    } else if (!entry.role && row.role) {
      entry.role = row.role;
    }
    byUser.set(key, entry);
  }

  const ids = [...byUser.keys()].filter((id): id is string => id !== null);
  if (ids.length > 0) {
    const users = await prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, email: true },
    });
    for (const u of users) {
      const entry = byUser.get(u.id);
      if (entry) {
        entry.name = u.name;
        entry.email = u.email;
      }
    }
  }

  return {
    feature,
    since: since.toISOString(),
    totalEvents,
    users: [...byUser.values()].sort((a, b) => b.total - a.total),
  };
}

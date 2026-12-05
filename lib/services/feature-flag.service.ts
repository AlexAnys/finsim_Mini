import { prisma } from "@/lib/db/prisma";
import { FEATURES, getFeatureDefinition } from "@/lib/features/registry";
import { logAuditEvent } from "@/lib/services/audit.service";
import { summarizeUsage, type UsageSummary } from "@/lib/services/usage.service";

/**
 * 试做功能开关。
 *
 * 判断规则（decideFeature）：
 * - paused（紧急停用）优先，任何人都视为关闭；
 * - rollout = all：所有人打开；users：只对名单里的人打开；off 或表里没有：关闭。
 *
 * 读失败时「是否打开」返回 false（宁可暂时看不到新功能），「是否紧急停用」返回 false
 * （不因为一次读库失败就把学生正在用的东西收起来）。
 * 结果在进程内缓存 15 秒，管理员修改后立即清掉本进程缓存。
 */

export type FeatureRolloutMode = "off" | "users" | "all";

export interface FeatureFlagSnapshot {
  rollout: FeatureRolloutMode;
  paused: boolean;
  userIds: ReadonlySet<string>;
}

const CACHE_TTL_MS = 15_000;
const OFF: FeatureFlagSnapshot = { rollout: "off", paused: false, userIds: new Set() };
const cache = new Map<string, { value: FeatureFlagSnapshot; expiresAt: number }>();

export function invalidateFeatureCache(key?: string) {
  if (key) cache.delete(key);
  else cache.clear();
}

async function loadFlag(key: string): Promise<FeatureFlagSnapshot> {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now) return hit.value;
  const row = await prisma.featureFlag.findUnique({
    where: { key },
    include: { grants: { select: { userId: true } } },
  });
  const value: FeatureFlagSnapshot = row
    ? {
        rollout: row.rollout as FeatureRolloutMode,
        paused: row.paused,
        userIds: new Set(row.grants.map((g) => g.userId)),
      }
    : OFF;
  cache.set(key, { value, expiresAt: now + CACHE_TTL_MS });
  return value;
}

export function decideFeature(flag: FeatureFlagSnapshot, userId: string | null | undefined): boolean {
  if (flag.paused) return false;
  if (flag.rollout === "all") return true;
  if (flag.rollout === "users") return !!userId && flag.userIds.has(userId);
  return false;
}

/** 这个人现在能不能看到这个试做功能的入口。 */
export async function isFeatureEnabled(key: string, userId: string | null | undefined): Promise<boolean> {
  if (!getFeatureDefinition(key)) return false;
  try {
    return decideFeature(await loadFlag(key), userId);
  } catch (error) {
    console.error(`[feature] 读取开关失败，按关闭处理: ${key}`, error);
    return false;
  }
}

/** 是否处于紧急停用。已经发布给学生的内容据此决定是否收起。 */
export async function isFeaturePaused(key: string): Promise<boolean> {
  if (!getFeatureDefinition(key)) return false;
  try {
    return (await loadFlag(key)).paused;
  } catch (error) {
    console.error(`[feature] 读取紧急停用状态失败，按未停用处理: ${key}`, error);
    return false;
  }
}

/** 当前用户能看到的全部试做功能，供前端一次取回。 */
export async function listEnabledFeatures(userId: string): Promise<string[]> {
  const enabled: string[] = [];
  for (const def of FEATURES) {
    if (await isFeatureEnabled(def.key, userId)) enabled.push(def.key);
  }
  return enabled;
}

// ---------- 管理员 ----------

export interface FeatureGrantView {
  userId: string;
  name: string;
  email: string;
  role: string;
  note: string | null;
  createdAt: string;
}

export interface FeatureAdminView {
  key: string;
  name: string;
  description: string;
  completeUse: string;
  actionLabels: Readonly<Record<string, string>>;
  rollout: FeatureRolloutMode;
  paused: boolean;
  updatedAt: string | null;
  grants: FeatureGrantView[];
  usage: UsageSummary;
}

function requireDefinition(key: string) {
  const def = getFeatureDefinition(key);
  if (!def) throw new Error("FEATURE_NOT_FOUND");
  return def;
}

export async function listFeaturesForAdmin(): Promise<FeatureAdminView[]> {
  const rows = await prisma.featureFlag.findMany({
    include: {
      grants: {
        orderBy: { createdAt: "asc" },
        include: { user: { select: { id: true, name: true, email: true, role: true } } },
      },
    },
  });
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return Promise.all(
    FEATURES.map(async (def) => {
      const row = byKey.get(def.key);
      return {
        key: def.key,
        name: def.name,
        description: def.description,
        completeUse: def.completeUse,
        actionLabels: def.actionLabels,
        rollout: (row?.rollout ?? "off") as FeatureRolloutMode,
        paused: row?.paused ?? false,
        updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
        grants: (row?.grants ?? []).map((g) => ({
          userId: g.userId,
          name: g.user.name,
          email: g.user.email,
          role: g.user.role,
          note: g.note ?? null,
          createdAt: g.createdAt.toISOString(),
        })),
        usage: await summarizeUsage(def.key),
      };
    }),
  );
}

export async function updateFeatureFlag(
  key: string,
  patch: { rollout?: FeatureRolloutMode; paused?: boolean },
  actorId: string,
) {
  requireDefinition(key);
  const before = await prisma.featureFlag.findUnique({ where: { key } });
  const row = await prisma.featureFlag.upsert({
    where: { key },
    create: { key, rollout: patch.rollout ?? "off", paused: patch.paused ?? false, updatedBy: actorId },
    update: { ...patch, updatedBy: actorId },
  });
  invalidateFeatureCache(key);
  await logAuditEvent({
    action: "feature_flag.update",
    actorRole: "admin",
    actorId,
    targetId: key,
    targetType: "FeatureFlag",
    metadata: {
      before: before ? { rollout: before.rollout, paused: before.paused } : null,
      after: { rollout: row.rollout, paused: row.paused },
    },
  });
  return { key: row.key, rollout: row.rollout as FeatureRolloutMode, paused: row.paused };
}

/**
 * 按邮箱把功能开放给某个人。只开名单时顺手把 rollout 设为 users，
 * 省得管理员加了人却忘了切换范围；已经是 all 的保持不变。
 */
export async function grantFeatureByEmail(key: string, email: string, actorId: string, note?: string) {
  requireDefinition(key);
  const user = await prisma.user.findFirst({
    where: { email: { equals: email.trim(), mode: "insensitive" } },
    select: { id: true, name: true, email: true, role: true },
  });
  if (!user) throw new Error("USER_NOT_FOUND");

  const flag = await prisma.featureFlag.upsert({
    where: { key },
    create: { key, rollout: "users", updatedBy: actorId },
    update: {},
  });
  if (flag.rollout === "off") {
    await prisma.featureFlag.update({ where: { key }, data: { rollout: "users", updatedBy: actorId } });
  }
  await prisma.featureGrant.upsert({
    where: { flagKey_userId: { flagKey: key, userId: user.id } },
    create: { flagKey: key, userId: user.id, note: note ?? null, createdBy: actorId },
    update: { note: note ?? null },
  });
  invalidateFeatureCache(key);
  await logAuditEvent({
    action: "feature_flag.grant",
    actorRole: "admin",
    actorId,
    targetId: key,
    targetType: "FeatureFlag",
    metadata: { userId: user.id, email: user.email },
  });
  return user;
}

export async function revokeFeatureGrant(key: string, userId: string, actorId: string) {
  requireDefinition(key);
  await prisma.featureGrant.deleteMany({ where: { flagKey: key, userId } });
  invalidateFeatureCache(key);
  await logAuditEvent({
    action: "feature_flag.revoke",
    actorRole: "admin",
    actorId,
    targetId: key,
    targetType: "FeatureFlag",
    metadata: { userId },
  });
}

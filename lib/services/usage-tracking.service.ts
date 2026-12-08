import { getCatalogFeature, isClientAction, resolveFeatureByPath } from "@/lib/features/catalog";
import { isFeatureEnabled, isFeaturePaused } from "@/lib/services/feature-flag.service";
import { recordUsage } from "@/lib/services/usage.service";

/**
 * 功能目录的自动使用记录（页面打开、页面里的标签和弹窗、登记过的按钮）。
 *
 * 只记谁、什么时候、哪个功能、哪个动作：地址只用来认出功能，不存；不记作答和对话内容。
 * - 用户和角色只取登录态；角色不在功能的 roles 里的不记（学生打不开老师的功能）。
 * - 同一人同一功能同一动作，「打开」30 分钟内只记一次，其他动作 1 分钟内只记一次，
 *   所以数字是「用了几回」而不是「刷新了几次」。
 * - 每人每分钟最多 60 次上报（重复的也算）；试做功能对老师没打开或紧急停用时不记。
 * - 写入失败不影响页面（recordUsage 自己吞掉错误）。
 */

export type TrackResult =
  | { recorded: true; feature: string; action: string }
  | { recorded: false; reason: "UNKNOWN_PAGE" | "UNKNOWN_FEATURE" | "ROLE_NOT_ALLOWED" | "ACTION_NOT_ALLOWED" | "FEATURE_OFF" | "DUPLICATE" | "RATE_LIMITED" | "WRITE_FAILED" };

export const OPEN_DEDUPE_MS = 30 * 60_000;
export const ACTION_DEDUPE_MS = 60_000;
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 60;
const MAX_KEYS = 20_000;

const lastSeen = new Map<string, number>();
const rate = new Map<string, { start: number; count: number }>();

function prune(now: number) {
  if (lastSeen.size < MAX_KEYS) return;
  for (const [key, at] of lastSeen) if (now - at > OPEN_DEDUPE_MS) lastSeen.delete(key);
  for (const [key, w] of rate) if (now - w.start > RATE_WINDOW_MS) rate.delete(key);
}

function takeRate(userId: string, now: number): boolean {
  const w = rate.get(userId);
  if (!w || now - w.start >= RATE_WINDOW_MS) {
    rate.set(userId, { start: now, count: 1 });
    return true;
  }
  if (w.count >= RATE_MAX) return false;
  w.count += 1;
  return true;
}

/** 仅测试用 */
export function __resetUsageTracking() {
  lastSeen.clear();
  rate.clear();
}

export async function trackUsage(input: {
  userId: string;
  role: string;
  path?: string;
  feature?: string;
  action?: string;
}): Promise<TrackResult> {
  const def = input.path ? resolveFeatureByPath(input.path, input.role) : getCatalogFeature(input.feature ?? "");
  if (!def) return { recorded: false, reason: input.path ? "UNKNOWN_PAGE" : "UNKNOWN_FEATURE" };
  if (!(def.roles as readonly string[]).includes(input.role)) return { recorded: false, reason: "ROLE_NOT_ALLOWED" };
  const action = input.path ? "open" : (input.action ?? "open");
  // 交卷、发布、催交只由服务端在成功后记录，浏览器上报的不收
  if (!isClientAction(def.key, action)) return { recorded: false, reason: "ACTION_NOT_ALLOWED" };
  if (def.flag) {
    if (await isFeaturePaused(def.flag)) return { recorded: false, reason: "FEATURE_OFF" };
    if (input.role !== "student" && !(await isFeatureEnabled(def.flag, input.userId))) {
      return { recorded: false, reason: "FEATURE_OFF" };
    }
  }

  const now = Date.now();
  prune(now);
  // 先限频（重复的请求也占额度），再去重
  if (!takeRate(input.userId, now)) return { recorded: false, reason: "RATE_LIMITED" };
  const key = `${input.userId}:${def.key}:${action}`;
  const seen = lastSeen.get(key);
  if (seen !== undefined && now - seen < (action === "open" ? OPEN_DEDUPE_MS : ACTION_DEDUPE_MS)) {
    return { recorded: false, reason: "DUPLICATE" };
  }
  lastSeen.set(key, now);

  const ok = await recordUsage({ feature: def.key, action, userId: input.userId, role: input.role });
  if (!ok) {
    lastSeen.delete(key); // 没写进去，下次再试
    return { recorded: false, reason: "WRITE_FAILED" };
  }
  return { recorded: true, feature: def.key, action };
}

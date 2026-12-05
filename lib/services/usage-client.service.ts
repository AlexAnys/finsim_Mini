import { isClientAction } from "@/lib/features/registry";
import { isFeatureEnabled, isFeaturePaused } from "@/lib/services/feature-flag.service";
import { recordUsage } from "@/lib/services/usage.service";

/**
 * 浏览器上报的功能使用。比服务端记录多三道检查，防止有人随手伪造数字、影响推广或收回的判断：
 * 1. 动作和角色必须在 registry 的 clientActions 里登记过（学生不能报「老师查看」）；
 * 2. 老师、管理员上报时，这个功能必须对他打开；任何人上报时，功能不能处于紧急停用；
 * 3. 每人每功能每分钟最多 60 条。
 * 用户和角色只取登录态，不取请求体。
 */

export type ClientUsageResult =
  | { recorded: true }
  | { recorded: false; reason: "ACTION_NOT_ALLOWED" | "FEATURE_NOT_ENABLED" | "FEATURE_PAUSED" | "RATE_LIMITED" | "WRITE_FAILED" };

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 60;
const windows = new Map<string, { start: number; count: number }>();

function takeQuota(key: string): boolean {
  const now = Date.now();
  const w = windows.get(key);
  if (!w || now - w.start >= WINDOW_MS) {
    windows.set(key, { start: now, count: 1 });
    return true;
  }
  if (w.count >= MAX_PER_WINDOW) return false;
  w.count += 1;
  return true;
}

/** 仅测试用：清空频率计数。 */
export function __clearClientUsageQuota() {
  windows.clear();
}

export async function recordClientUsage(input: {
  feature: string;
  action: string;
  userId: string;
  role: string;
  targetType?: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
}): Promise<ClientUsageResult> {
  if (!isClientAction(input.feature, input.action, input.role)) {
    return { recorded: false, reason: "ACTION_NOT_ALLOWED" };
  }
  if (await isFeaturePaused(input.feature)) return { recorded: false, reason: "FEATURE_PAUSED" };
  if (input.role !== "student" && !(await isFeatureEnabled(input.feature, input.userId))) {
    return { recorded: false, reason: "FEATURE_NOT_ENABLED" };
  }
  if (!takeQuota(`${input.userId}:${input.feature}`)) return { recorded: false, reason: "RATE_LIMITED" };
  const ok = await recordUsage(input);
  return ok ? { recorded: true } : { recorded: false, reason: "WRITE_FAILED" };
}

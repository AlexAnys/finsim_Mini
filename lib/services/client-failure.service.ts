import { ownerOfPage } from "@/lib/features/api-owners";
import { recordFailure } from "@/lib/services/server-failure-log";

/** 同一个人在同一个功能上遇到同一种错误，10 分钟内只算一次；一个人一小时最多记 20 次，免得一个坏掉的浏览器刷满记录 */
const SAME_MS = 10 * 60_000;
const HOUR_MS = 60 * 60_000;
const PER_HOUR = 20;
const MAX_KEYS = 5_000;

const seen = new Map<string, number>();
const hourly = new Map<string, { start: number; count: number }>();

/** 仅测试用 */
export function __resetClientFailures() {
  seen.clear();
  hourly.clear();
}

/** 浏览器报来的错误。地址只用来认出功能，存的是登记过的功能，不存带 id 的真实地址 */
export async function recordClientFailure(input: { path: string; kind: "page" | "script"; code: string; userId: string; role: string }): Promise<boolean> {
  const now = Date.now();
  if (seen.size > MAX_KEYS) for (const [key, at] of seen) if (now - at > SAME_MS) seen.delete(key);
  if (hourly.size > MAX_KEYS) for (const [key, w] of hourly) if (now - w.start > HOUR_MS) hourly.delete(key);

  const feature = ownerOfPage(input.path, input.role);
  const key = `${input.userId}|${feature}|${input.kind}|${input.code}`;
  const last = seen.get(key);
  if (last !== undefined && now - last < SAME_MS) return false;
  const window = hourly.get(input.userId);
  const current = window && now - window.start < HOUR_MS ? window : { start: now, count: 0 };
  if (current.count >= PER_HOUR) return false;
  current.count += 1;
  hourly.set(input.userId, current);
  seen.set(key, now);
  await recordFailure({ source: input.kind, feature, route: feature === "unknown" ? "unknown" : `page:${feature}`, code: input.code, userId: input.userId, role: input.role });
  return true;
}

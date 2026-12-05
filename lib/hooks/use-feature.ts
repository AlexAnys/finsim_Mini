"use client";

import { useEffect, useState } from "react";

/**
 * 试做功能的前端开关与使用上报。
 *
 * useFeature(key)：加载中返回 null，之后返回 true / false。同一页面多次调用只请求一次；
 * 页面一直开着时每分钟重新取一次，管理员改了开关 1 分钟内生效。
 * reportUsage(...)：只能上报 registry 里登记为 clientActions 的动作，失败静默。
 */

const TTL_MS = 60_000;
let cached: { at: number; value: Set<string> } | null = null;
let pending: Promise<Set<string>> | null = null;
const listeners = new Set<(value: Set<string>) => void>();
let timer: ReturnType<typeof setInterval> | null = null;

async function fetchEnabled(force = false): Promise<Set<string>> {
  if (!force && cached && Date.now() - cached.at < TTL_MS) return cached.value;
  if (!pending) {
    pending = fetch("/api/features", { cache: "no-store" })
      .then((res) => res.json())
      .then((json) => {
        if (!json?.success) return cached?.value ?? new Set<string>(); // 失败不缓存，下次重试
        const value = new Set<string>(json.data?.enabled ?? []);
        cached = { at: Date.now(), value };
        listeners.forEach((fn) => fn(value));
        return value;
      })
      .catch(() => cached?.value ?? new Set<string>())
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

/** 订阅开关变化；有订阅者时每分钟重新取一次。返回取消订阅函数。 */
export function subscribeFeatures(fn: (value: Set<string>) => void) {
  listeners.add(fn);
  if (!timer) timer = setInterval(() => void fetchEnabled(true), TTL_MS);
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export function useFeature(key: string): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(() =>
    cached && Date.now() - cached.at < TTL_MS ? cached.value.has(key) : null,
  );
  useEffect(() => {
    let alive = true;
    const unsubscribe = subscribeFeatures((set) => setEnabled(set.has(key)));
    void fetchEnabled().then((set) => {
      if (alive) setEnabled(set.has(key));
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [key]);
  return enabled;
}

/** 仅供测试：清掉模块级缓存和定时器。 */
export function __resetFeatureCache() {
  cached = null;
  pending = null;
  listeners.clear();
  if (timer) clearInterval(timer);
  timer = null;
}

export function reportUsage(
  feature: string,
  action: string,
  extra: { targetType?: string; targetId?: string; metadata?: Record<string, unknown> } = {},
) {
  void fetch("/api/usage", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ feature, action, ...extra }),
    keepalive: true,
  }).catch(() => undefined);
}

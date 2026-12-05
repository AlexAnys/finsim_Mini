"use client";

import { useEffect, useState } from "react";

/**
 * 试做功能的前端开关与使用上报。
 *
 * useFeature(key)：加载中返回 null，之后返回 true / false。同一页面多次调用只请求一次。
 * reportUsage(...)：只能上报 registry 里登记为 clientActions 的动作，失败静默。
 */

const TTL_MS = 60_000;
let cached: { at: number; value: Set<string> } | null = null;
let pending: Promise<Set<string>> | null = null;

async function fetchEnabled(): Promise<Set<string>> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value;
  if (!pending) {
    pending = fetch("/api/features")
      .then((res) => res.json())
      .then((json) => {
        if (!json?.success) return new Set<string>(); // 失败不缓存，下次重试
        const value = new Set<string>(json.data?.enabled ?? []);
        cached = { at: Date.now(), value };
        return value;
      })
      .catch(() => new Set<string>())
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

export function useFeature(key: string): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(() =>
    cached && Date.now() - cached.at < TTL_MS ? cached.value.has(key) : null,
  );
  useEffect(() => {
    let alive = true;
    void fetchEnabled().then((set) => {
      if (alive) setEnabled(set.has(key));
    });
    return () => {
      alive = false;
    };
  }, [key]);
  return enabled;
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

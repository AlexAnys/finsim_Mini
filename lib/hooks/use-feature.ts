"use client";

import { useEffect, useState } from "react";

/**
 * 试做功能的前端开关与使用上报。
 *
 * useFeature(key)：加载中返回 null，之后返回 true / false。同一页面多次调用只请求一次；
 * 页面一直开着时每分钟重新取一次，管理员改了开关 1 分钟内生效。
 * useFeaturePaused(key)：这个功能是否被紧急停用（学生端据此收起已发布任务里的试做部分）。
 * reportUsage(...)：只能上报 registry 里登记为 clientActions 的动作，失败静默。
 */

const TTL_MS = 60_000;
export interface FeatureState {
  enabled: Set<string>;
  paused: Set<string>;
}
const EMPTY: FeatureState = { enabled: new Set(), paused: new Set() };
let cached: { at: number; value: FeatureState } | null = null;
let pending: Promise<FeatureState> | null = null;
const listeners = new Set<(value: FeatureState) => void>();
let timer: ReturnType<typeof setInterval> | null = null;

async function fetchEnabled(force = false): Promise<FeatureState> {
  if (!force && cached && Date.now() - cached.at < TTL_MS) return cached.value;
  if (!pending) {
    pending = fetch("/api/features", { cache: "no-store" })
      .then((res) => res.json())
      .then((json) => {
        if (!json?.success) return cached?.value ?? EMPTY; // 失败不缓存，下次重试
        const value: FeatureState = {
          enabled: new Set<string>(json.data?.enabled ?? []),
          paused: new Set<string>(json.data?.paused ?? []),
        };
        cached = { at: Date.now(), value };
        listeners.forEach((fn) => fn(value));
        return value;
      })
      .catch(() => cached?.value ?? EMPTY)
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

/** 订阅开关变化；有订阅者时每分钟重新取一次。返回取消订阅函数。 */
export function subscribeFeatures(fn: (value: FeatureState) => void) {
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

function useFeatureValue(pick: (s: FeatureState) => boolean, deps: unknown[]): boolean | null {
  const [value, setValue] = useState<boolean | null>(() =>
    cached && Date.now() - cached.at < TTL_MS ? pick(cached.value) : null,
  );
  useEffect(() => {
    let alive = true;
    const unsubscribe = subscribeFeatures((s) => setValue(pick(s)));
    void fetchEnabled().then((s) => {
      if (alive) setValue(pick(s));
    });
    return () => {
      alive = false;
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return value;
}

export function useFeature(key: string): boolean | null {
  return useFeatureValue((s) => s.enabled.has(key), [key]);
}

export function useFeaturePaused(key: string): boolean | null {
  return useFeatureValue((s) => s.paused.has(key), [key]);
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

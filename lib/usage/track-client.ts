"use client";

import { useEffect } from "react";
import type { CatalogKey } from "@/lib/features/catalog";

/**
 * 浏览器端的功能使用上报（功能目录）。只发功能 key、动作或当前地址，不发页面内容。
 * 同一地址 / 同一功能动作在本页 30 分钟内只发一次（服务端还会再去重）；没记上（网络错误、服务端写入失败）
 * 就删掉这条，下次打开再发。失败不打扰用户。
 */

const OPEN_MS = 30 * 60_000;
const ACTION_MS = 60_000;
const sent = new Map<string, number>();

type Payload = { path: string } | { feature: string; action?: string };

export function sendUsage(payload: Payload) {
  const isOpen = "path" in payload || !payload.action || payload.action === "open";
  const key = "path" in payload ? `path:${payload.path}` : `feature:${payload.feature}:${payload.action ?? "open"}`;
  const now = Date.now();
  const last = sent.get(key);
  if (last !== undefined && now - last < (isOpen ? OPEN_MS : ACTION_MS)) return;
  sent.set(key, now);
  const retryLater = () => {
    if (sent.get(key) === now) sent.delete(key);
  };
  void fetch("/api/usage/track", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    keepalive: true,
  })
    .then(async (res) => {
      if (!res.ok) return retryLater();
      // 服务端判为重复、不收（角色、开关、未登记）的不用重发；只有写入失败要重发
      const json = await res.json().catch(() => null);
      if (json?.data?.reason === "WRITE_FAILED") retryLater();
    })
    .catch(retryLater);
}

/** 页面里的功能（标签、弹窗、面板）显示出来时记一次「打开」。传 false 表示这次不记。 */
export function useFeatureOpen(feature: CatalogKey | false) {
  useEffect(() => {
    if (feature) sendUsage({ feature });
  }, [feature]);
}

/** 放在标签内容或弹窗内容里：显示出来时记一次「打开」，不渲染任何东西。 */
export function FeatureOpen({ feature }: { feature: CatalogKey }) {
  useFeatureOpen(feature);
  return null;
}

/** 仅测试用 */
export function __resetSentUsage() {
  sent.clear();
}

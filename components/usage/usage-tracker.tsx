"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { sendUsage } from "@/lib/usage/track-client";

/**
 * 全站自动使用记录（功能目录）：登录后每打开一个页面记一次（服务端按地址认出是哪个功能），
 * 点到带 data-usage 属性（写成「功能 key:动作」）的按钮记一次该动作。只发地址和功能名，不发页面内容。
 */
export function UsageTracker() {
  const { status } = useSession();
  const pathname = usePathname();

  useEffect(() => {
    if (status === "authenticated" && pathname) sendUsage({ path: pathname });
  }, [status, pathname]);

  useEffect(() => {
    if (status !== "authenticated") return;
    const onClick = (event: MouseEvent) => {
      const target = event.target as Element | null;
      const value = target?.closest?.("[data-usage]")?.getAttribute("data-usage");
      if (!value) return;
      const [feature, action] = value.split(":");
      if (feature) sendUsage({ feature, action: action || undefined });
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [status]);

  return null;
}

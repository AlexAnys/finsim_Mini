"use client";

import { useEffect } from "react";
import { browserError } from "@/lib/usage/browser-errors";

/**
 * 页面崩掉或点了没反应时告诉服务器（POST /api/usage/failure）。只发当前地址和错误类型，不发报错原文和页面内容。
 * 上报失败不管：不能因为上报再给用户添一个错误。
 */
type Kind = "page" | "script";

/** 更新网站后旧页面找不到旧文件、断网、浏览器自己的提示，都不是功能坏了 */
function ordinary(error: Error): boolean {
  return (
    error.name === "ChunkLoadError" || error.name === "AbortError" ||
    /Loading (CSS )?chunk|dynamically imported module|Failed to fetch|Load failed|NetworkError|network connection|ResizeObserver/i.test(error.message)
  );
}

export function reportFailure(kind: Kind, error: unknown) {
  if (typeof window === "undefined" || !(error instanceof Error) || ordinary(error)) return;
  void fetch("/api/usage/failure", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: window.location.pathname, kind, code: browserError(error.name) }),
    keepalive: true,
  }).catch(() => {});
}

/** 放在 error.tsx 里：页面崩掉、换成「出错了」时报一次。带 digest 的是服务器出的错，那边已经记过 */
export function useReportCrash(error: Error & { digest?: string }) {
  useEffect(() => {
    if (!error.digest) reportFailure("page", error);
  }, [error]);
}

/** 只认我们自己的程序：浏览器插件和别的脚本的错误不算 */
function isOurs(source: string | undefined): boolean {
  return !!source && source.includes(`${window.location.origin}/_next/static/`);
}

/** 页面没崩、但点了按钮程序出错：用户看到的是「点了没反应」 */
export function watchScriptErrors(): () => void {
  const onError = (event: ErrorEvent) => {
    if (isOurs(event.filename)) reportFailure("script", event.error);
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    const reason: unknown = event.reason;
    if (reason instanceof Error && isOurs(reason.stack)) reportFailure("script", reason);
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}

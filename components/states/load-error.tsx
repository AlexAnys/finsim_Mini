"use client";

import Link from "next/link";
import { AlertCircle } from "lucide-react";

const BUTTON = "inline-flex h-9 items-center rounded-lg border border-line bg-surface px-4 text-[13px] font-medium text-ink-2 hover:bg-paper-alt";

/** 页面没加载出来：说明原因，给一个重试。以前只有一行红字，学生只能自己想到去刷新 */
export function LoadError({ message, onRetry, back }: { message: string; onRetry?: () => void; back?: { href: string; label: string } }) {
  return (
    <div role="alert" className="flex flex-col items-center justify-center gap-2 px-4 py-20 text-center">
      <AlertCircle className="size-8 text-danger" aria-hidden="true" />
      <p className="text-sm text-danger">{message}</p>
      <div className="mt-1 flex flex-wrap justify-center gap-2">
        <button type="button" className={BUTTON} onClick={onRetry ?? (() => window.location.reload())}>重试</button>
        {back && <Link href={back.href} className={BUTTON}>{back.label}</Link>}
      </div>
    </div>
  );
}

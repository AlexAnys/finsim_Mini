"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

interface OpenState {
  open: boolean;
  hadContent: boolean;
}

// 只在从空白变为有内容时自动展开（例如 AI 填入），其余时候尊重老师的选择。
export function nextOpen({ open, hadContent }: OpenState, hasContent: boolean) {
  return open || (!hadContent && hasContent);
}

interface OptionalSectionProps {
  title: string;
  summary: string;
  warning?: string;
  hasContent: boolean;
  children: ReactNode;
}

export function OptionalSection({ title, summary, warning, hasContent, children }: OptionalSectionProps) {
  const [state, setState] = useState({ open: hasContent, hadContent: hasContent });
  if (state.hadContent !== hasContent) {
    setState({ open: nextOpen(state, hasContent), hadContent: hasContent });
  }

  return (
    <section className="rounded-xl border border-line bg-surface">
      <button
        type="button"
        aria-expanded={state.open}
        onClick={() => setState({ ...state, open: !state.open })}
        className="flex w-full cursor-pointer items-center gap-2 rounded-xl px-4 py-3 text-left hover:bg-paper-alt"
      >
        <span className="flex flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-sm font-semibold text-ink">{title}</span>
          <span className="text-xs text-ink-3">{summary}</span>
          {warning && <span className="text-xs font-medium text-danger">{warning}</span>}
        </span>
        <ChevronDown className={cn("size-4 shrink-0 text-ink-3", state.open && "rotate-180")} />
      </button>
      {state.open && <div className="flex flex-col gap-3.5 px-4 pb-4">{children}</div>}
    </section>
  );
}

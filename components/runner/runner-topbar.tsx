"use client";

import * as React from "react";
import { ArrowLeft, Loader2, type LucideIcon } from "lucide-react";

export interface RunnerTopbarAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  loading?: boolean;
  loadingLabel?: string;
  icon?: LucideIcon;
  /** "primary" = white bg + ink text, "secondary" = transparent + white border */
  variant?: "primary" | "secondary";
}

export interface RunnerTopbarProps {
  onBack: () => void;
  backLabel?: string;
  title: string;
  subtitle?: string;
  /**
   * Slots between title and action buttons. Runner-specific meta:
   *   - simulation: <MoodPill /> + turns counter
   *   - quiz: progress bar + answered count + timer
   *   - subjective: "已保存在这台设备" chip + word count
   * Topbar does not interpret content — it just lays them out.
   */
  metaSlots?: React.ReactNode;
  /** Right-side action buttons (rendered in order). */
  actions?: RunnerTopbarAction[];
  /** Rendered before the action buttons, e.g. a "more" menu holding rarely used actions. */
  menu?: React.ReactNode;
  /** Phone-only meta (metaSlots are hidden there), e.g. the quiz countdown. */
  mobileMeta?: React.ReactNode;
  /**
   * Keep the bar (and its submit button) on screen while the page scrolls, just under the app's 56px top bar.
   * For runners that live inside the normal page (quiz, subjective); the fullscreen simulation does not need it.
   */
  sticky?: boolean;
  /** 返回按钮暂时不能点（例如交卷请求还在路上） */
  backDisabled?: boolean;
}

function ActionButton({ action }: { action: RunnerTopbarAction }) {
  const { label, onClick, disabled, loading, loadingLabel, icon: Icon, variant = "secondary" } = action;
  const Spinner = loading ? Loader2 : Icon;

  const baseClass =
    "touch-target inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed";

  const styleByVariant: React.CSSProperties =
    variant === "primary"
      ? { background: "#fff", color: "var(--fs-ink)" }
      : { background: "transparent", color: "rgba(255,255,255,0.85)", border: "1px solid rgba(255,255,255,0.2)" };

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || loading}
      className={baseClass}
      style={styleByVariant}
    >
      {Spinner && <Spinner size={11} className={loading ? "animate-spin" : ""} />}
      <span>{loading && loadingLabel ? loadingLabel : label}</span>
    </button>
  );
}

export function RunnerTopbar({
  onBack,
  backLabel = "返回任务",
  title,
  subtitle,
  metaSlots,
  actions,
  mobileMeta,
  sticky = false,
  menu,
  backDisabled = false,
}: RunnerTopbarProps) {
  return (
    <div
      className={`flex h-14 shrink-0 items-center gap-2 px-3 md:gap-4 md:px-5${sticky ? " sticky top-14 z-20" : ""}`}
      style={{ background: "var(--fs-ink)", color: "#fff" }}
      role="banner"
    >
      <button
        type="button"
        onClick={onBack}
        disabled={backDisabled}
        className="touch-target inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-[12px] font-medium transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 md:px-2.5"
        style={{ background: "rgba(255,255,255,0.08)", color: "#fff" }}
      >
        <ArrowLeft size={12} />
        <span className="hidden sm:inline">{backLabel}</span>
      </button>

      <div className="min-w-0 flex-shrink pl-1">
        <div className="truncate text-[13px] font-semibold leading-tight">
          {title}
        </div>
        {subtitle && (
          <div className="mt-0.5 hidden truncate text-xs text-brand-fg/75 md:block">
            {subtitle}
          </div>
        )}
      </div>

      {/* metaSlots 在手机端隐藏（mood badge / 轮次等浮窗），桌面端保留。不缩：名字太长时截名字，倒计时和按钮要露全 */}
      <div className="hidden flex-[1_0_auto] items-center gap-3 whitespace-nowrap md:flex">
        {metaSlots}
      </div>
      {mobileMeta && (
        <div className="ml-auto flex shrink-0 items-center gap-1.5 md:hidden">{mobileMeta}</div>
      )}

      {((actions && actions.length > 0) || menu) && (
        <div className="ml-auto flex flex-shrink-0 items-center gap-1.5 md:ml-0">
          {menu}
          {actions?.map((a, i) => (
            <ActionButton key={`${a.label}-${i}`} action={a} />
          ))}
        </div>
      )}
    </div>
  );
}

"use client";

// 教师任务页顶部「处理进度」（TEACH-B）：一句话说明还有什么没处理完、为什么；
// 复核原因和复核入口；单独的未交提醒；低频的公布设置默认收起。

import { useState } from "react";
import { AlertTriangle, BellRing, ChevronDown, ChevronUp, ClipboardCheck, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PROGRESS_GROUPS, describeOpenWork, type ProgressGroupKey, type ProgressSummary } from "./progress-groups";
import type { ReleaseMode } from "./release-config-card";

const MAX_NAMES = 8;

export interface ProgressSummaryPanelProps {
  summary: ProgressSummary;
  /** 按分组布置的任务：本页拿不到准确的未交名单，催交以服务端为准 */
  groupAssigned: boolean;
  /** 任务已发布才能催交 */
  canRemind: boolean;
  releaseMode: ReleaseMode;
  autoReleaseAt: string | null;
  onViewGroup: (key: ProgressGroupKey) => void;
  onReview: () => void;
  onRemind: () => void;
  /** 收起的公布设置（ReleaseConfigCard） */
  releaseSettings: React.ReactNode;
}

function releaseModeLabel(mode: ReleaseMode, at: string | null) {
  if (mode !== "auto") return "手动公布";
  if (!at) return "自动公布 · 批改完就公布";
  return `自动公布 · ${new Date(at).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}`;
}

export function ProgressSummaryPanel({
  summary,
  groupAssigned,
  canRemind,
  releaseMode,
  autoReleaseAt,
  onViewGroup,
  onReview,
  onRemind,
  releaseSettings,
}: ProgressSummaryPanelProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { counts, reviewReasons, missing } = summary;
  const missingNames = missing?.slice(0, MAX_NAMES).map((m) => m.name) ?? [];

  return (
    <section aria-labelledby="progress-summary-heading" className="rounded-xl border border-line bg-surface" data-testid="progress-summary">
      <div className="flex flex-col gap-3 px-4 pb-3 pt-4 md:flex-row md:items-start md:justify-between md:px-5">
        <div className="min-w-0">
          <h2 id="progress-summary-heading" className="text-[13px] font-semibold text-ink">
            处理进度
          </h2>
          <p className="mt-1 text-[12.5px] leading-relaxed text-ink-3" data-testid="progress-open-text">
            {describeOpenWork(summary)}
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {PROGRESS_GROUPS.map((g) => (
              <button
                key={g.key}
                type="button"
                onClick={() => onViewGroup(g.key)}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-paper-alt px-2 py-1 text-[11.5px] text-ink-3 hover:border-brand hover:text-brand"
              >
                {g.label}
                <b className="font-mono tabular-nums text-ink" data-testid={`progress-count-${g.key}`}>
                  {counts[g.key]}
                </b>
              </button>
            ))}
          </div>
        </div>
        <button
          type="button"
          onClick={() => setSettingsOpen((v) => !v)}
          aria-expanded={settingsOpen}
          aria-controls="release-settings-panel"
          className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-md border border-line px-2.5 py-1.5 text-[11.5px] text-ink-3 hover:bg-paper-alt"
        >
          <Send className="size-3 text-brand" aria-hidden="true" />
          公布设置：{releaseModeLabel(releaseMode, autoReleaseAt)}
          {settingsOpen ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
        </button>
      </div>

      <div className="grid gap-3 border-t border-line-2 px-4 py-3 md:grid-cols-2 md:px-5">
        {/* 复核原因 + 入口 */}
        <div className={`rounded-lg px-3.5 py-3 ${counts.review > 0 ? "bg-warn-soft" : "bg-paper-alt"}`} data-testid="progress-review">
          <div className="flex items-center justify-between gap-2">
            <div className={`flex items-center gap-1.5 text-[12.5px] font-semibold ${counts.review > 0 ? "text-warn" : "text-ink-4"}`}>
              <AlertTriangle className="size-3.5" aria-hidden="true" />
              {counts.review > 0 ? `${counts.review} 份需复核` : "没有需要复核的提交"}
            </div>
            {counts.review > 0 && (
              <Button size="xs" variant="outline" onClick={onReview} className="bg-surface">
                <ClipboardCheck className="size-3" />
                去复核
              </Button>
            )}
          </div>
          {reviewReasons.length > 0 ? (
            <ul className="mt-1.5 space-y-1 text-[11.5px] leading-snug text-ink-3">
              {reviewReasons.slice(0, 3).map((r) => (
                <li key={r.reason} className="line-clamp-2">
                  {r.count > 1 ? `${r.count} 份：` : ""}
                  {r.reason}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-[11.5px] text-ink-5">AI 拿不准或对话记录对不上时会放到这里，复核前不会公布。</p>
          )}
        </div>

        {/* 未交提醒（和批改、公布分开） */}
        <div className="rounded-lg bg-paper-alt px-3.5 py-3" data-testid="progress-missing">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink-2">
              <BellRing className="size-3.5 text-ochre" aria-hidden="true" />
              {groupAssigned || missing === null
                ? `已交 ${summary.submittedStudents} 人`
                : missing.length > 0
                  ? `还有 ${missing.length} 人未交`
                  : "全部学生都已提交"}
            </div>
            {canRemind && (groupAssigned || missing === null || missing.length > 0) && (
              <Button size="xs" variant="outline" onClick={onRemind} className="bg-surface">
                {groupAssigned || missing === null ? "提醒未交的学生" : `提醒未交的 ${missing.length} 人`}
              </Button>
            )}
          </div>
          <p className="mt-1.5 text-[11.5px] leading-snug text-ink-3">
            {groupAssigned || missing === null
              ? "按分组布置或名单没取全时，这里不列名字；提醒只发给还没交的学生，10 分钟内不重复。"
              : missing.length > 0
                ? `${missingNames.join("、")}${missing.length > MAX_NAMES ? ` 等 ${missing.length} 人` : ""}。提醒会发到学生的站内通知，10 分钟内不重复。`
                : "不需要催交。"}
          </p>
        </div>
      </div>

      {settingsOpen && (
        <div id="release-settings-panel" className="border-t border-line-2 px-4 py-3 md:px-5">
          {releaseSettings}
        </div>
      )}
    </section>
  );
}

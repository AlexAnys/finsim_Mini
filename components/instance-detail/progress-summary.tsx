"use client";

// 教师任务页顶部「处理进度」（TEACH-B 方案 B）：已交几份、几份暂不能公布、为什么；
// 需复核（名单、原因、去复核）和未出分（待批改 / 批改中 / 批改失败）两个框；
// 未交提醒单独放在右上；低频的公布设置默认收起。
// 提交列表没加载出来时只说加载失败、给重试，不推算份数和谁没交。

import { useState } from "react";
import { AlertTriangle, BellRing, ChevronDown, ChevronRight, ChevronUp, ClipboardCheck, PenLine, RotateCcw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { HELD_BACK_REASON, describeOpenWork, heldBackNote, type ProgressGroupKey, type ProgressSummary } from "./progress-groups";
import type { ReleaseMode } from "./release-config-card";

const MAX_NAMES = 6;

export interface ProgressSummaryPanelProps {
  summary: ProgressSummary;
  /** 提交列表没加载出来 */
  loadError?: boolean;
  onRetryLoad?: () => void;
  /** 截止时间（未交提醒里显示） */
  dueAt?: string | null;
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

function shortTime(iso: string) {
  return new Date(iso).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function releaseModeLabel(mode: ReleaseMode, at: string | null) {
  if (mode !== "auto") return "手动";
  if (!at) return "自动 · 批改完就公布";
  return `自动 · ${shortTime(at)}`;
}

function names(list: ReadonlyArray<{ name: string }>) {
  const shown = list.slice(0, MAX_NAMES).map((m) => m.name).join("、");
  return list.length > MAX_NAMES ? `${shown} 等 ${list.length} 人` : shown;
}

export function ProgressSummaryPanel({
  summary,
  loadError = false,
  onRetryLoad,
  dueAt,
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
  const { counts, unscored, reviewReasons, missing } = summary;
  const total = counts.unscored + counts.review + counts.releasable + counts.released;
  const blocked = counts.unscored + counts.review;
  // 只有提交列表和名单都拿到了、而且不是按分组布置，才列未交的人
  const knownMissing = !loadError && !groupAssigned ? missing : null;

  const settingsToggle = (
    <button
      type="button"
      onClick={() => setSettingsOpen((v) => !v)}
      aria-expanded={settingsOpen}
      aria-controls="release-settings-panel"
      className="touch-target inline-flex shrink-0 items-center gap-1.5 rounded-md border border-line px-2.5 py-1.5 text-xs text-ink-3 hover:bg-paper-alt"
    >
      <Send className="size-3 text-brand" aria-hidden="true" />
      公布设置：{releaseModeLabel(releaseMode, autoReleaseAt)}
      {settingsOpen ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
    </button>
  );

  return (
    <section aria-labelledby="progress-summary-heading" className="rounded-xl border border-line bg-surface" data-testid="progress-summary">
      <div className="flex flex-col gap-3 px-4 pb-3 pt-4 xl:flex-row xl:items-start xl:justify-between md:px-5">
        <div className="min-w-0">
          {loadError ? (
            <>
              <h2 id="progress-summary-heading" className="text-[15px] font-semibold text-danger">
                提交列表没加载出来
              </h2>
              <p className="mt-1 text-[12.5px] text-ink-3" data-testid="progress-load-error">
                现在算不出各组份数和谁没交，先不显示，重试后再处理。
              </p>
              {onRetryLoad && (
                <Button size="xs" variant="outline" className="mt-2" onClick={onRetryLoad}>
                  <RotateCcw className="size-3" />
                  重试
                </Button>
              )}
            </>
          ) : (
            <>
              <h2 id="progress-summary-heading" className="text-[15px] font-semibold text-ink">
                {total === 0 ? "还没有学生交作业" : blocked > 0 ? `已交 ${total} 份，${blocked} 份暂不能公布` : `已交 ${total} 份`}
              </h2>
              {total > 0 && (
                <p className="mt-1 flex flex-wrap items-center gap-x-1 text-[12px] text-ink-4">
                  {blocked > 0 && <span>暂不能公布 {blocked} =</span>}
                  <CountLink k="review" label="需复核" n={counts.review} onViewGroup={onViewGroup} />
                  <span>+</span>
                  <CountLink k="unscored" label="未出分" n={counts.unscored} onViewGroup={onViewGroup} />
                  <span>·</span>
                  <CountLink k="releasable" label="可公布" n={counts.releasable} onViewGroup={onViewGroup} />
                  <span>·</span>
                  <CountLink k="released" label="已公布" n={counts.released} onViewGroup={onViewGroup} />
                </p>
              )}
              {summary.heldBack > 0 && (
                <p className="mt-1 text-[12px] text-warn" data-testid="progress-held-back">
                  <button type="button" onClick={() => onViewGroup("releasable")} title={HELD_BACK_REASON} className="rounded text-left hover:underline">
                    「可公布」里有 {heldBackNote(summary.heldBack)}，学生现在看不到成绩。点这里去看
                  </button>
                </p>
              )}
              <p className="sr-only" data-testid="progress-open-text">
                {describeOpenWork(summary)}
              </p>
            </>
          )}
        </div>

        <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center md:justify-between xl:flex-col xl:items-end">
          {/* 未交提醒（和批改、公布分开） */}
          {!loadError && (
            <div
              className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-line px-3 py-1.5 text-[12px] text-ink-3"
              data-testid="progress-missing"
            >
              <BellRing className="size-3.5 text-ochre" aria-hidden="true" />
              <span>
                {knownMissing === null
                  ? `已交 ${summary.submittedStudents} 人${groupAssigned ? "（按分组布置，未交名单以提醒时为准）" : "（名单没取全，不列未交的人）"}`
                  : knownMissing.length > 0
                    ? `还有 ${knownMissing.length} 人未交：${names(knownMissing)}`
                    : "全部学生都已提交"}
                {dueAt ? ` · 截止 ${shortTime(dueAt)}` : ""}
              </span>
              {canRemind && (knownMissing === null || knownMissing.length > 0) && (
                <Button size="xs" variant="outline" onClick={onRemind} className="bg-surface">
                  {knownMissing === null ? "提醒未交的学生" : `提醒未交的 ${knownMissing.length} 人`}
                </Button>
              )}
            </div>
          )}
          {settingsToggle}
        </div>
      </div>

      {!loadError && (counts.review > 0 || counts.unscored > 0) && (
        <div className="grid gap-3 border-t border-line-2 px-4 py-3 md:grid-cols-2 md:px-5">
          {/* 需复核：名单 + 原因 + 去复核 */}
          {counts.review > 0 && (
            <div className="flex items-start justify-between gap-3 rounded-lg border border-warn/30 bg-warn-soft px-3.5 py-2.5" data-testid="progress-review">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-warn">
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                  需复核 {counts.review} 份 · {names(summary.reviewStudents)}
                </div>
                <ul className="mt-1 space-y-0.5 text-xs leading-snug text-ink-3">
                  {reviewReasons.slice(0, 2).map((r) => (
                    <li key={r.reason} className="line-clamp-2">
                      {r.count > 1 ? `${r.count} 份：` : ""}
                      {r.reason}
                    </li>
                  ))}
                </ul>
              </div>
              <Button size="xs" variant="outline" onClick={onReview} className="shrink-0 bg-surface">
                <ClipboardCheck className="size-3" />
                去复核
                <ChevronRight className="size-3" />
              </Button>
            </div>
          )}
          {/* 未出分：各是什么情况 */}
          {counts.unscored > 0 && (
            <div className="flex items-start justify-between gap-3 rounded-lg border border-line bg-paper-alt px-3.5 py-2.5" data-testid="progress-unscored">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-ink-2">
                  <PenLine className="size-3.5 shrink-0 text-ink-4" aria-hidden="true" />
                  未出分 {counts.unscored} 份
                </div>
                <p className="mt-1 text-xs text-ink-3">
                  待批改 {unscored.queued + unscored.withdrawn} · 批改中 {unscored.grading} · 批改失败 {unscored.failed}
                </p>
              </div>
              <Button size="xs" variant="outline" onClick={() => onViewGroup("unscored")} className="shrink-0 bg-surface">
                查看
                <ChevronRight className="size-3" />
              </Button>
            </div>
          )}
        </div>
      )}

      {settingsOpen && (
        <div id="release-settings-panel" className="border-t border-line-2 px-4 py-3 md:px-5">
          {releaseSettings}
        </div>
      )}
    </section>
  );
}

function CountLink({
  k,
  label,
  n,
  onViewGroup,
}: {
  k: ProgressGroupKey;
  label: string;
  n: number;
  onViewGroup: (key: ProgressGroupKey) => void;
}) {
  return (
    <button type="button" onClick={() => onViewGroup(k)} className="touch-target rounded px-0.5 hover:bg-paper-alt hover:text-brand">
      {label} <b className="font-mono tabular-nums text-ink" data-testid={`progress-count-${k}`}>{n}</b>
    </button>
  );
}

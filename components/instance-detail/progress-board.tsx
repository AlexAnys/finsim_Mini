"use client";

// 教师任务页提交列表「按处理进度分组」（TEACH-B 方案 B）：① 未出分 ② 需复核 ③ 可公布 ④ 已公布 四列。
// 桌面四列并排；窄屏用顶部分段切换一次看一列。每列底部是这一组能做的事：
// 未出分「开始批改」、需复核说明评分前不会进入可公布、可公布列出「只发给本组：名单」和「公布本组 N 份」。
// 公布前再确认人数和名单，只发当前看得到的可公布提交（服务端写库时还会再核对一次资格）。

import { useMemo, useState } from "react";
import { AlertTriangle, Loader2, Lock, RotateCcw, Send, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { scoreDiff, type NormalizedSubmission } from "./submissions-utils";
import {
  PROGRESS_GROUPS,
  HELD_BACK_REASON,
  buildReleasePlan,
  groupSubmissions,
  heldBackNote,
  isGradableNow,
  type ProgressGroupKey,
  type ReleasePlan,
} from "./progress-groups";
import { ReleaseConfirmDialog } from "./release-confirm-dialog";

const MAX_ROSTER_NAMES = 6;

const UNSCORED_STATUS: Record<string, { label: string; cls: string }> = {
  submitted: { label: "待批改", cls: "bg-paper-alt text-ink-3" },
  grading: { label: "批改中", cls: "bg-info-soft text-info" },
  failed: { label: "批改失败", cls: "bg-danger-soft text-danger" },
};

function formatTime(iso: string) {
  return new Date(iso).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export interface ProgressBoardProps {
  /** 已按搜索筛选、排序好的提交 */
  rows: NormalizedSubmission[];
  /** 有没有搜索筛选（公布确认里说明只公布筛选出的） */
  filtered: boolean;
  activeGroup: ProgressGroupKey | null;
  onActiveGroupChange: (key: ProgressGroupKey) => void;
  onOpenGrading: (id: string) => void;
  onGradeQueue?: (ids: string[]) => void;
  onRetryGrade?: (id: string) => void;
  onRelease?: (id: string, released: boolean) => void;
  onReleaseGroup?: (ids: string[]) => Promise<void> | void;
  releasingId: string | null;
  retryingId: string | null;
  bulkReleasing: boolean;
}

export function ProgressBoard({
  rows,
  filtered,
  activeGroup,
  onActiveGroupChange,
  onOpenGrading,
  onGradeQueue,
  onRetryGrade,
  onRelease,
  onReleaseGroup,
  releasingId,
  retryingId,
  bulkReleasing,
}: ProgressBoardProps) {
  const groups = useMemo(() => groupSubmissions(rows), [rows]);
  const plan = useMemo(() => buildReleasePlan(groups.releasable), [groups.releasable]);
  // 打开确认框时定下名单：确认框开着时列表刷新，也只发确认框里列出的这些
  const [confirmPlan, setConfirmPlan] = useState<ReleasePlan | null>(null);
  // 窄屏一次看一列：默认第一列有内容的
  const fallback = PROGRESS_GROUPS.find((g) => groups[g.key].length > 0)?.key ?? "unscored";
  const active = activeGroup ?? fallback;
  const rosterNames = plan.students.map((s) => s.name);

  return (
    <div className="space-y-3" data-testid="progress-board">
      {/* 窄屏：分段切换四组 */}
      <div role="tablist" aria-label="处理进度分组" className="grid grid-cols-4 gap-1 rounded-lg bg-paper-alt p-1 lg:hidden">
        {PROGRESS_GROUPS.map((g) => {
          const selected = active === g.key;
          return (
            <button
              key={g.key}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`progress-group-${g.key}`}
              onClick={() => onActiveGroupChange(g.key)}
              className={`flex flex-col items-center rounded-md px-1 py-1.5 text-[12px] font-medium ${
                selected ? "bg-surface text-ink shadow-sm" : "text-ink-4"
              }`}
            >
              {g.label}
              <span className="font-mono text-[11px] tabular-nums text-ink-5">{groups[g.key].length}</span>
            </button>
          );
        })}
      </div>

      <div className="grid gap-3 lg:grid-cols-4">
        {PROGRESS_GROUPS.map((g, index) => {
          const list = groups[g.key];
          const gradable = g.key === "unscored" ? list.filter(isGradableNow) : [];
          const highlight = g.key === "releasable" && plan.ids.length > 0;
          return (
            <section
              key={g.key}
              id={`progress-group-${g.key}`}
              aria-labelledby={`progress-group-${g.key}-title`}
              data-testid={`progress-group-${g.key}`}
              className={`${active === g.key ? "flex" : "hidden"} min-w-0 flex-col overflow-hidden rounded-xl bg-surface lg:flex ${
                highlight ? "border-2 border-brand shadow-fs" : "border border-line"
              }`}
            >
              <header className="flex items-center gap-2 border-b border-line-2 px-3.5 py-2.5" title={g.hint}>
                <span
                  className="grid size-5 shrink-0 place-items-center rounded-full border border-line font-mono text-[11px] font-semibold text-ink-3"
                  aria-hidden="true"
                >
                  {index + 1}
                </span>
                <h3 id={`progress-group-${g.key}-title`} className="text-[13.5px] font-semibold text-ink">
                  {g.label}
                </h3>
                <span className="text-[12px] tabular-nums text-ink-5">{list.length} 份</span>
              </header>

              {list.length === 0 ? (
                <p className="flex-1 px-3.5 py-6 text-center text-[12px] text-ink-5">{filtered ? "没有符合搜索的提交" : "暂无"}</p>
              ) : (
                <ul className="max-h-[520px] flex-1 divide-y divide-line-2 overflow-y-auto">
                  {list.map((row) => (
                    <ProgressCard
                      key={row.id}
                      row={row}
                      group={g.key}
                      onOpenGrading={onOpenGrading}
                      onRetryGrade={onRetryGrade}
                      onRelease={onRelease}
                      releasing={releasingId === row.id}
                      retrying={retryingId === row.id}
                    />
                  ))}
                </ul>
              )}

              {/* 列底：这一组能做的事 */}
              <footer className="border-t border-line-2 bg-paper-alt px-3.5 py-2.5" data-testid={`progress-group-${g.key}-footer`}>
                {g.key === "unscored" &&
                  (onGradeQueue && gradable.length > 0 ? (
                    <Button size="sm" variant="outline" className="w-full bg-surface" onClick={() => onGradeQueue(gradable.map((r) => r.id))}>
                      <Sparkles className="size-3" />
                      开始批改（{gradable.length} 份）
                    </Button>
                  ) : (
                    <p className="text-[11.5px] text-ink-5">{list.length > 0 ? "AI 正在批改的会自动出分，不用重复批改" : "没有待出分的提交"}</p>
                  ))}
                {g.key === "review" && (
                  <p className="flex items-center gap-1.5 text-[11.5px] text-ink-4">
                    <Lock className="size-3 shrink-0" aria-hidden="true" />
                    评分前不会进入可公布
                  </p>
                )}
                {g.key === "releasable" &&
                  (onReleaseGroup && plan.ids.length > 0 ? (
                    <>
                      <p className="mb-2 text-[11.5px] leading-snug text-ink-3" data-testid="release-scope">
                        只发给本组：
                        {rosterNames.slice(0, MAX_ROSTER_NAMES).join("、")}
                        {rosterNames.length > MAX_ROSTER_NAMES ? ` 等 ${rosterNames.length} 人` : ""}
                      </p>
                      <Button size="sm" className="w-full" onClick={() => setConfirmPlan(plan)} disabled={bulkReleasing}>
                        {bulkReleasing ? <Loader2 className="size-3 animate-spin" /> : <Send className="size-3" />}
                        公布本组 {plan.ids.length} 份
                      </Button>
                    </>
                  ) : (
                    plan.heldBack === 0 && <p className="text-[11.5px] text-ink-5">没有可以公布的提交</p>
                  ))}
                {g.key === "releasable" && plan.heldBack > 0 && (
                  <p className="mt-1.5 text-[11.5px] leading-snug text-warn first:mt-0" title={HELD_BACK_REASON} data-testid="held-back-note">
                    {plan.ids.length > 0 ? "另有 " : ""}
                    {heldBackNote(plan.heldBack)}
                  </p>
                )}
                {g.key === "released" && <p className="text-[11.5px] text-ink-4">学生已能看到分数与 AI 评语</p>}
              </footer>
            </section>
          );
        })}
      </div>

      <ReleaseConfirmDialog
        open={confirmPlan !== null}
        onOpenChange={(open) => !open && setConfirmPlan(null)}
        plan={confirmPlan ?? plan}
        title={`公布本组 ${(confirmPlan ?? plan).ids.length} 份成绩？`}
        scope={filtered ? "「可公布」这一组里搜索筛选出的" : "「可公布」这一组的"}
        onConfirm={(ids) => {
          setConfirmPlan(null);
          if (onReleaseGroup) void onReleaseGroup(ids);
        }}
      />
    </div>
  );
}

function ProgressCard({
  row,
  group,
  onOpenGrading,
  onRetryGrade,
  onRelease,
  releasing,
  retrying,
}: {
  row: NormalizedSubmission;
  group: ProgressGroupKey;
  onOpenGrading: (id: string) => void;
  onRetryGrade?: (id: string) => void;
  onRelease?: (id: string, released: boolean) => void;
  releasing: boolean;
  retrying: boolean;
}) {
  const diff = scoreDiff(row.score, row.aiScore);
  const status = UNSCORED_STATUS[row.status];
  return (
    <li className="px-3.5 py-2.5" data-submission-id={row.id}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-[13px] font-semibold text-ink">{row.studentName}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-5">
            <span className="tabular-nums">{formatTime(row.submittedAt)}</span>
            {group === "review" && row.aiScore != null && <span>· AI 初判 {row.aiScore}</span>}
            {group === "releasable" && row.releaseSuppressed && (
              <span className="rounded bg-warn-soft px-1.5 py-px font-medium text-warn" title={HELD_BACK_REASON} data-testid="held-back-badge">
                不会自动公布
              </span>
            )}
          </div>
        </div>
        {group === "unscored" ? (
          <div className="flex shrink-0 items-center gap-1.5">
            {row.status === "submitted" && (
              <Button size="xs" variant="outline" onClick={() => onOpenGrading(row.id)}>
                批改
              </Button>
            )}
            {row.status === "grading" && status && (
              <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium ${status.cls}`}>
                <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                {status.label}
              </span>
            )}
            {row.status === "failed" && onRetryGrade && (
              <Button size="xs" variant="outline" onClick={() => onRetryGrade(row.id)} disabled={retrying}>
                {retrying ? <Loader2 className="size-3 animate-spin" /> : <RotateCcw className="size-3" />}
                重试
              </Button>
            )}
          </div>
        ) : group === "review" ? null : (
          <div className="shrink-0 text-right tabular-nums">
            {row.score == null ? (
              <span className="text-[12px] text-ink-5">—</span>
            ) : (
              <span className="text-[15px] font-bold text-ink">
                {row.score}
                <span className="ml-0.5 text-[11px] font-medium text-ink-5">/{row.maxScore ?? 100}</span>
              </span>
            )}
            {row.aiScore != null && (
              <div className={`text-[10.5px] ${diff != null && Math.abs(diff) > 5 ? "text-warn" : "text-ink-5"}`}>
                AI {row.aiScore} · 分差 {diff == null ? 0 : `${diff > 0 ? "+" : ""}${diff}`}
              </div>
            )}
          </div>
        )}
      </div>

      {group === "unscored" && row.status === "failed" && (
        <div className="mt-1.5 flex items-center gap-2 text-[11.5px]">
          <span className={`rounded px-1.5 py-px font-medium ${UNSCORED_STATUS.failed.cls}`}>批改失败</span>
          <button type="button" onClick={() => onOpenGrading(row.id)} className="text-ink-3 underline-offset-2 hover:text-brand hover:underline">
            手动批改
          </button>
        </div>
      )}
      {group === "unscored" && row.status === "grading" && (
        <p className="mt-1 text-[11px] text-ink-5">AI 正在批改，完成后自动出分</p>
      )}

      {group === "review" && (
        <>
          {row.reviewReason && (
            <p
              className="mt-1.5 flex items-start gap-1 rounded-md bg-warn-soft px-2 py-1.5 text-[11.5px] leading-snug text-warn"
              title={row.reviewReason}
            >
              <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
              <span className="line-clamp-3">{row.reviewReason}</span>
            </p>
          )}
          <Button size="xs" variant="outline" onClick={() => onOpenGrading(row.id)} className="mt-1.5 w-full border-warn/40 text-warn">
            核对对话并评分
          </Button>
        </>
      )}

      {(group === "releasable" || group === "released") && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          {group === "releasable" && onRelease && (
            <Button size="xs" variant="outline" onClick={() => onRelease(row.id, true)} disabled={releasing}>
              公布
            </Button>
          )}
          {group === "released" && onRelease && (
            <button
              type="button"
              onClick={() => onRelease(row.id, false)}
              disabled={releasing}
              className="text-[11.5px] text-ink-4 hover:text-danger disabled:opacity-50"
            >
              撤回公布
            </button>
          )}
          <Button size="xs" variant="ghost" onClick={() => onOpenGrading(row.id)}>
            复评
          </Button>
        </div>
      )}
    </li>
  );
}

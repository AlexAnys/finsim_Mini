"use client";

// 教师任务页提交列表「按处理进度分组」（TEACH-B）：未出分 / 需复核 / 可公布 / 已公布 四列。
// 桌面四列并排；窄屏用顶部分段切换一次看一列。只有「可公布」列有「公布本组 N 份」，
// 公布前列出人数和名单，只发当前看得到的可公布提交（服务端仍按原条件再过滤）。

import { useMemo, useState } from "react";
import { AlertTriangle, Loader2, RotateCcw, Send, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { scoreDiff, type NormalizedSubmission } from "./submissions-utils";
import {
  PROGRESS_GROUPS,
  buildReleasePlan,
  groupSubmissions,
  isGradableNow,
  type ProgressGroupKey,
} from "./progress-groups";

const GROUP_TONE: Record<ProgressGroupKey, { bar: string; badge: string }> = {
  unscored: { bar: "border-t-ink-5", badge: "bg-paper-alt text-ink-3" },
  review: { bar: "border-t-warn", badge: "bg-warn-soft text-warn" },
  releasable: { bar: "border-t-brand", badge: "bg-brand-soft text-brand" },
  released: { bar: "border-t-success", badge: "bg-success-soft text-success-deep" },
};

const UNSCORED_STATUS: Record<string, { label: string; cls: string }> = {
  submitted: { label: "待批改", cls: "bg-paper-alt text-ink-3" },
  grading: { label: "AI 批改中", cls: "bg-warn-soft text-warn" },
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
  const [confirmOpen, setConfirmOpen] = useState(false);
  // 窄屏一次看一列：默认第一列有内容的
  const fallback = PROGRESS_GROUPS.find((g) => groups[g.key].length > 0)?.key ?? "unscored";
  const active = activeGroup ?? fallback;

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
        {PROGRESS_GROUPS.map((g) => {
          const list = groups[g.key];
          const tone = GROUP_TONE[g.key];
          const gradable = g.key === "unscored" ? list.filter(isGradableNow) : g.key === "review" ? list : [];
          return (
            <section
              key={g.key}
              id={`progress-group-${g.key}`}
              aria-labelledby={`progress-group-${g.key}-title`}
              data-testid={`progress-group-${g.key}`}
              className={`${active === g.key ? "flex" : "hidden"} min-w-0 flex-col overflow-hidden rounded-xl border border-t-[3px] border-line bg-surface lg:flex ${tone.bar}`}
            >
              <header className="border-b border-line-2 px-3.5 pb-2.5 pt-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 id={`progress-group-${g.key}-title`} className="flex items-center gap-1.5 text-[13.5px] font-semibold text-ink">
                    {g.label}
                    <span className={`rounded px-1.5 font-mono text-[11px] tabular-nums ${tone.badge}`}>{list.length}</span>
                  </h3>
                  {g.key === "releasable" && onReleaseGroup && plan.ids.length > 0 && (
                    <Button size="xs" onClick={() => setConfirmOpen(true)} disabled={bulkReleasing}>
                      {bulkReleasing ? <Loader2 className="size-3 animate-spin" /> : <Send className="size-3" />}
                      公布本组 {plan.ids.length} 份
                    </Button>
                  )}
                  {(g.key === "unscored" || g.key === "review") && onGradeQueue && gradable.length > 0 && (
                    <Button size="xs" variant="outline" onClick={() => onGradeQueue(gradable.map((r) => r.id))}>
                      <Sparkles className="size-3" />
                      {g.key === "review" ? "逐份复核" : "逐份批改"} {gradable.length}
                    </Button>
                  )}
                </div>
                <p className="mt-1 text-[11.5px] leading-snug text-ink-5">{g.hint}</p>
              </header>

              {list.length === 0 ? (
                <p className="px-3.5 py-6 text-center text-[12px] text-ink-5">{filtered ? "没有符合搜索的提交" : "暂无"}</p>
              ) : (
                <ul className="max-h-[560px] divide-y divide-line-2 overflow-y-auto">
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
            </section>
          );
        })}
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>公布本组 {plan.ids.length} 份成绩？</AlertDialogTitle>
            <AlertDialogDescription>
              只公布「可公布」这一组{filtered ? "里搜索筛选出的" : "的"} {plan.ids.length} 份，共 {plan.students.length} 名学生。
              未出分、需复核和已公布的提交不会发出{plan.heldBack > 0 ? `；你撤回过的 ${plan.heldBack} 份也不在其中，需要的话单独公布` : ""}。公布后学生能看到分数和评语，并收到站内通知。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul className="max-h-48 space-y-1 overflow-y-auto rounded-md border border-line bg-paper-alt px-3 py-2 text-[13px] text-ink-2" aria-label="公布名单" data-testid="release-roster">
            {plan.students.map((s) => (
              <li key={s.id}>{s.name}</li>
            ))}
          </ul>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (onReleaseGroup && plan.ids.length > 0) void onReleaseGroup(plan.ids);
              }}
            >
              确认公布 {plan.ids.length} 份
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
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
            {group === "unscored" && status && <span className={`rounded px-1.5 py-px font-medium ${status.cls}`}>{status.label}</span>}
            {group === "releasable" && row.releaseSuppressed && (
              <span className="rounded bg-paper-alt px-1.5 py-px font-medium text-ink-4" title="你撤回过公布，不会随本组一起公布">
                撤回过
              </span>
            )}
          </div>
        </div>
        <div className="shrink-0 text-right tabular-nums">
          {row.score == null ? (
            <span className="text-[12px] text-ink-5">{group === "review" && row.aiScore != null ? `AI ${row.aiScore}` : "—"}</span>
          ) : (
            <span className="text-[15px] font-bold text-ink">
              {row.score}
              <span className="ml-0.5 text-[11px] font-medium text-ink-5">/{row.maxScore ?? 100}</span>
            </span>
          )}
          {diff != null && diff !== 0 && (
            <div className={`text-[10.5px] ${Math.abs(diff) > 5 ? "text-warn" : "text-ink-5"}`}>
              比 AI {diff > 0 ? "+" : ""}
              {diff}
            </div>
          )}
        </div>
      </div>

      {group === "review" && row.reviewReason && (
        <p className="mt-1.5 flex items-start gap-1 text-[11.5px] leading-snug text-warn" title={row.reviewReason}>
          <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
          <span className="line-clamp-2">{row.reviewReason}</span>
        </p>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {group === "unscored" && row.status === "grading" && <span className="text-[11.5px] text-ink-5">AI 正在批改，完成后自动出分</span>}
        {group === "unscored" && row.status === "submitted" && (
          <Button size="xs" onClick={() => onOpenGrading(row.id)}>
            批改
          </Button>
        )}
        {group === "unscored" && row.status === "failed" && (
          <>
            {onRetryGrade && (
              <Button size="xs" variant="outline" onClick={() => onRetryGrade(row.id)} disabled={retrying}>
                {retrying ? <Loader2 className="size-3 animate-spin" /> : <RotateCcw className="size-3" />}
                重试
              </Button>
            )}
            <Button size="xs" variant="ghost" onClick={() => onOpenGrading(row.id)}>
              手动批改
            </Button>
          </>
        )}
        {group === "review" && (
          <Button size="xs" variant="outline" onClick={() => onOpenGrading(row.id)} className="border-warn/40 text-warn">
            复核
          </Button>
        )}
        {group === "releasable" && (
          <>
            {onRelease && (
              <Button size="xs" variant="outline" onClick={() => onRelease(row.id, true)} disabled={releasing}>
                公布
              </Button>
            )}
            <Button size="xs" variant="ghost" onClick={() => onOpenGrading(row.id)}>
              复评
            </Button>
          </>
        )}
        {group === "released" && (
          <>
            {onRelease && (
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
          </>
        )}
      </div>
    </li>
  );
}

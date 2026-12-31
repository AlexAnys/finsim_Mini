"use client";

import { useMemo, useRef, useState, useCallback } from "react";
import { Search, Download, Sparkles, AlertCircle, Send, RotateCcw, Columns3, List } from "lucide-react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  filterSubmissions,
  formatDuration,
  scoreDiff,
  sortSubmissions,
  statusCounts,
  type NormalizedSubmission,
  type SubmissionAnalysisStatus,
  type SubmissionFilterKey,
  type SubmissionSortKey,
} from "./submissions-utils";
import { ProgressBoard } from "./progress-board";
import { HELD_BACK_REASON, buildReleasePlan, type ProgressGroupKey, type ReleasePlan } from "./progress-groups";
import { ReleaseConfirmDialog } from "./release-confirm-dialog";

/** 提交列表的两种看法：按处理进度分组（默认）/ 原来的全部列表 */
export type SubmissionsView = "groups" | "list";

const VIRTUALIZE_THRESHOLD = 50;
const ROW_HEIGHT = 64;
const TABLE_GRID_COLS =
  "grid-cols-[40px_minmax(180px,1.6fr)_100px_120px_80px_80px_120px_120px_180px]";
// 上面各列、间距和左边距合计 1132px，再留滚动条的宽；比这窄，分批显示的行会自己横滚，和表头错开
const TABLE_MIN_WIDTH = "min-w-[1152px]";

const statusBadge: Record<string, { label: string; cls: string }> = {
  submitted: { label: "待批改", cls: "bg-paper-alt text-ink-3" },
  grading: { label: "批改中", cls: "bg-warn-soft text-warn" },
  graded: { label: "已出分", cls: "bg-success-soft text-success-deep" },
  failed: { label: "批改失败", cls: "bg-danger-soft text-danger" },
};

// PR-SIM-1b · D1 公布状态徽标
const analysisStatusBadge: Record<
  SubmissionAnalysisStatus,
  { label: string; cls: string; tip?: string }
> = {
  pending: {
    label: "等待分析",
    cls: "bg-paper-alt text-ink-4",
    tip: "AI 分析尚未完成，无法公布",
  },
  analyzed_unreleased: {
    label: "已分析·未公布",
    cls: "bg-warn-soft text-warn",
  },
  released: {
    label: "已公布",
    cls: "bg-success-soft text-success-deep",
  },
};

const filterTabs: Array<{ key: SubmissionFilterKey; label: string }> = [
  { key: "all", label: "全部" },
  { key: "submitted", label: "待批改" },
  { key: "grading", label: "批改中" },
  { key: "graded", label: "已出分" },
  { key: "failed", label: "失败" },
];

function avatarBg(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash << 5) - hash + seed.charCodeAt(i);
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 40%, 88%)`;
}

interface SubmissionRowProps {
  row: NormalizedSubmission;
  index: number;
  selected: boolean;
  onToggleSelect: (id: string) => void;
  onOpenGrading: (id: string) => void;
  onRelease: (id: string, release: boolean) => void;
  onRetryGrade: (id: string) => void;
  releasingId: string | null;
  retryingId: string | null;
  height?: number;
}

function SubmissionRow({
  row,
  selected,
  onToggleSelect,
  onOpenGrading,
  onRelease,
  onRetryGrade,
  releasingId,
  retryingId,
  height,
}: SubmissionRowProps) {
  const status = statusBadge[row.status] || statusBadge.submitted;
  const analysis = analysisStatusBadge[row.analysisStatus];
  const diff = scoreDiff(row.score, row.aiScore);
  const submittedAt = new Date(row.submittedAt).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const isThisRowReleasing = releasingId === row.id;
  const isThisRowRetrying = retryingId === row.id;

  return (
    <div
      style={{ height: height ? `${height}px` : undefined }}
      className={`grid ${TABLE_GRID_COLS} items-center gap-3 border-b border-line-2 px-4 py-2 hover:bg-paper-alt/60`}
    >
      <div className="flex items-center justify-center">
        <Checkbox
          checked={selected}
          onCheckedChange={() => onToggleSelect(row.id)}
          aria-label={`选择 ${row.studentName}`}
        />
      </div>
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          className="grid size-8 shrink-0 place-items-center rounded-md text-[12px] font-semibold text-ink-2"
          style={{ background: avatarBg(row.studentId) }}
          aria-hidden
        >
          {row.studentName.slice(-2)}
        </span>
        <div className="min-w-0">
          <div className="truncate text-[13px] font-semibold text-ink">
            {row.studentName}
          </div>
          <div className="text-[11px] tabular-nums text-ink-5">
            {formatDuration(row.durationSeconds)}
          </div>
        </div>
      </div>
      <div>
        <span
          className={`inline-block rounded px-2 py-0.5 text-[11px] font-semibold ${status.cls}`}
        >
          {status.label}
        </span>
      </div>
      <div>
        <span
          className={`inline-block rounded px-2 py-0.5 text-[11px] font-semibold ${analysis.cls}`}
          title={analysis.tip}
        >
          {analysis.label}
        </span>
        {row.reviewReason && (
          <span
            className="ml-1 inline-block rounded bg-warn-soft px-2 py-0.5 text-[11px] font-semibold text-warn"
            title={row.reviewReason}
            data-testid="review-needed-badge"
          >
            需复核
          </span>
        )}
        {row.releaseSuppressed && row.status === "graded" && !row.reviewReason && (
          <span
            className="ml-1 inline-block rounded bg-warn-soft px-2 py-0.5 text-[11px] font-semibold text-warn"
            title={HELD_BACK_REASON}
            data-testid="held-back-badge"
          >
            不会自动公布
          </span>
        )}
      </div>
      <div className="text-right tabular-nums">
        {row.score == null ? (
          <span className="text-ink-5">—</span>
        ) : (
          <span className="text-[14px] font-bold text-ink">
            {row.score}
            <span className="ml-0.5 text-[11px] font-medium text-ink-5">
              /{row.maxScore ?? 100}
            </span>
          </span>
        )}
      </div>
      <div className="text-right tabular-nums">
        {row.aiScore == null ? (
          <span className="text-ink-5">—</span>
        ) : (
          <span className="text-[13px] font-medium text-ink-3">{row.aiScore}</span>
        )}
      </div>
      <div className="text-[11.5px] tabular-nums">
        {diff != null ? (
          <span
            className={`inline-flex items-center rounded px-1.5 py-0.5 ${
              Math.abs(diff) > 5
                ? "bg-warn-soft text-warn"
                : "bg-paper-alt text-ink-4"
            }`}
          >
            {diff > 0 ? "+" : ""}
            {diff}
          </span>
        ) : (
          <span className="text-ink-5">—</span>
        )}
      </div>
      <div className="text-[11.5px] tabular-nums text-ink-4">{submittedAt}</div>
      <div className="flex items-center justify-end gap-1.5">
        <Button
          size="xs"
          variant={row.status === "graded" ? "outline" : "default"}
          onClick={() => onOpenGrading(row.id)}
          disabled={row.status === "grading"}
          title={row.status === "grading" ? "AI 正在批改，完成后再复评" : undefined}
        >
          {row.status === "graded" ? "复评" : row.status === "grading" ? "批改中" : "批改"}
        </Button>
        {row.status === "failed" && (
          <Button
            size="xs"
            variant="outline"
            onClick={() => onRetryGrade(row.id)}
            disabled={isThisRowRetrying}
          >
            {isThisRowRetrying ? (
              <span className="inline-block size-3 animate-spin rounded-full border border-current border-t-transparent" />
            ) : (
              <RotateCcw className="size-3" />
            )}
            重试
          </Button>
        )}
        {row.analysisStatus === "analyzed_unreleased" && !row.reviewReason && (
          <Button
            size="xs"
            onClick={() => onRelease(row.id, true)}
            disabled={isThisRowReleasing}
          >
            公布
          </Button>
        )}
        {row.analysisStatus === "released" && (
          <button
            type="button"
            onClick={() => onRelease(row.id, false)}
            disabled={isThisRowReleasing}
            className="text-[11.5px] text-ink-4 hover:text-danger disabled:opacity-50"
          >
            撤回公布
          </button>
        )}
        {row.analysisStatus === "pending" && (
          <span
            className="text-[11px] text-ink-5"
            title="等待 AI 分析完成"
          >
            —
          </span>
        )}
      </div>
    </div>
  );
}

export interface SubmissionsTabProps {
  rows: NormalizedSubmission[];
  loading: boolean;
  onOpenGrading: (submissionId: string) => void;
  onExport: () => void;
  onBulkGrade?: (ids: string[]) => void;
  // PR-SIM-1b · D1
  onRelease?: (submissionId: string, released: boolean) => Promise<void> | void;
  onBatchRelease?: (ids: string[]) => Promise<void> | void;
  onRetryGrade?: (submissionId: string) => Promise<void> | void;
  releasingId?: string | null;
  retryingId?: string | null;
  bulkReleasing?: boolean;
  /** TEACH-B：分组/列表切换由页面持有，顶部摘要可以直接跳到某一组 */
  view?: SubmissionsView;
  onViewChange?: (view: SubmissionsView) => void;
  activeGroup?: ProgressGroupKey | null;
  onActiveGroupChange?: (key: ProgressGroupKey) => void;
  /** 提交列表没加载出来：不显示分组和份数，给重试 */
  loadError?: boolean;
  onRetryLoad?: () => void;
}

export function SubmissionsTab({
  rows,
  loading,
  onOpenGrading,
  onExport,
  onBulkGrade,
  onRelease,
  onBatchRelease,
  onRetryGrade,
  releasingId = null,
  retryingId = null,
  bulkReleasing = false,
  view: viewProp,
  onViewChange,
  activeGroup: activeGroupProp,
  onActiveGroupChange,
  loadError = false,
  onRetryLoad,
}: SubmissionsTabProps) {
  const [ownView, setOwnView] = useState<SubmissionsView>("groups");
  const view = viewProp ?? ownView;
  const setView = (next: SubmissionsView) => {
    setOwnView(next);
    onViewChange?.(next);
  };
  const [ownGroup, setOwnGroup] = useState<ProgressGroupKey | null>(null);
  const activeGroup = activeGroupProp === undefined ? ownGroup : activeGroupProp;
  const setActiveGroup = (key: ProgressGroupKey) => {
    setOwnGroup(key);
    onActiveGroupChange?.(key);
  };
  const [filter, setFilter] = useState<SubmissionFilterKey>("all");
  const [sort, setSort] = useState<SubmissionSortKey>("time-desc");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const counts = useMemo(() => statusCounts(rows), [rows]);

  const visibleRows = useMemo(() => {
    return sortSubmissions(filterSubmissions(rows, filter, query), sort);
  }, [rows, filter, query, sort]);

  // 分组看法只用搜索和排序（状态筛选就是分组本身）
  const boardRows = useMemo(() => sortSubmissions(filterSubmissions(rows, "all", query), sort), [rows, query, sort]);

  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // PR-FIX-3 UX3: checkbox 显示"全选未批改" + checked 状态基于 eligible rows（非 graded）
  // 之前 bug: every() 含 graded 行 → 永远 false（toggleSelectAll 又只选 ungraded） →
  // checkbox 永远不显示"已勾选"状态，UX 不一致。
  // AI 正在批改的不进批量批改，避免重复批改
  const eligibleRows = useMemo(
    () => visibleRows.filter((r) => r.status !== "graded" && r.status !== "grading"),
    [visibleRows],
  );
  const allEligibleSelected =
    eligibleRows.length > 0 && eligibleRows.every((r) => selected.has(r.id));
  const toggleSelectAll = useCallback(() => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allEligibleSelected) {
        for (const r of eligibleRows) next.delete(r.id);
      } else {
        for (const r of eligibleRows) next.add(r.id);
      }
      return next;
    });
  }, [allEligibleSelected, eligibleRows]);

  const scrollerRef = useRef<HTMLDivElement | null>(null);

  const useVirtual = visibleRows.length > VIRTUALIZE_THRESHOLD;
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: useVirtual ? visibleRows.length : 0,
    getScrollElement: () => scrollerRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  });

  const gradingIds = useMemo(() => new Set(rows.filter((r) => r.status === "grading").map((r) => r.id)), [rows]);
  const bulkGradeIds = useMemo(() => Array.from(selected).filter((id) => !gradingIds.has(id)), [selected, gradingIds]);
  const handleBulkGrade = () => {
    if (!onBulkGrade || bulkGradeIds.length === 0) return;
    onBulkGrade(bulkGradeIds);
  };

  // 批量公布和「公布本组」同一套规则和确认：只取勾选里现在能公布、不带「不自动公布」标记的，先确认人数和名单再发
  const selectionPlan = useMemo(
    () => buildReleasePlan(selected.size === 0 ? [] : visibleRows.filter((r) => selected.has(r.id))),
    [selected, visibleRows],
  );
  const [listConfirmPlan, setListConfirmPlan] = useState<ReleasePlan | null>(null);

  const handleBatchReleaseClick = () => {
    if (!onBatchRelease || selectionPlan.ids.length === 0) return;
    setListConfirmPlan(selectionPlan);
  };

  const handleRowRelease = useCallback(
    (id: string, release: boolean) => {
      if (!onRelease) return;
      void onRelease(id, release);
    },
    [onRelease]
  );

  const handleRowRetryGrade = useCallback(
    (id: string) => {
      if (!onRetryGrade) return;
      void onRetryGrade(id);
    },
    [onRetryGrade]
  );

  return (
    <div
      id="tabpanel-submissions"
      role="tabpanel"
      aria-labelledby="tab-submissions"
      className="scroll-mt-20 space-y-3"
    >
      {/* Filter bar */}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2">
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-3 -translate-y-1/2 text-ink-5" />
          <input
            type="search"
            placeholder="搜索学生姓名"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full rounded-md border border-line bg-paper-alt py-1.5 pl-8 pr-3 text-xs text-ink outline-none focus:border-brand"
          />
        </div>

        <div className="flex gap-1 rounded-md bg-paper-alt p-0.5" role="group" aria-label="提交列表看法">
          {([
            { key: "groups", label: "按进度分组", icon: Columns3 },
            { key: "list", label: "全部列表", icon: List },
          ] as const).map((v) => (
            <button
              key={v.key}
              type="button"
              aria-pressed={view === v.key}
              onClick={() => setView(v.key)}
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11.5px] font-medium ${
                view === v.key ? "bg-surface text-ink shadow-sm" : "text-ink-4 hover:text-ink-2"
              }`}
            >
              <v.icon className="size-3" aria-hidden="true" />
              {v.label}
            </button>
          ))}
        </div>

        {view === "list" && (
          <div className="flex gap-1 rounded-md bg-paper-alt p-0.5">
            {filterTabs.map((t) => {
              const active = filter === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setFilter(t.key)}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11.5px] font-medium ${
                    active
                      ? "bg-surface text-ink shadow-sm"
                      : "text-ink-4 hover:text-ink-2"
                  }`}
                >
                  {t.label}
                  <span
                    className={`tabular-nums rounded px-1 text-[10px] ${
                      active ? "bg-paper-alt text-ink-5" : "text-ink-5"
                    }`}
                  >
                    {counts[t.key]}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="flex-1" />

        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as SubmissionSortKey)}
          className="rounded-md border border-line bg-paper-alt px-2 py-1.5 text-xs text-ink-3"
        >
          <option value="time-desc">最新提交</option>
          <option value="time-asc">最早提交</option>
          <option value="score-desc">分数从高到低</option>
          <option value="score-asc">分数从低到高</option>
          <option value="name">姓名</option>
        </select>
        <Button variant="outline" size="sm" onClick={onExport}>
          <Download className="size-3" />
          导出
        </Button>
        {view === "list" && onBulkGrade && (
          <Button
            size="sm"
            disabled={bulkGradeIds.length === 0}
            onClick={handleBulkGrade}
          >
            <Sparkles className="size-3" />
            批量批改 {bulkGradeIds.length > 0 ? `(${bulkGradeIds.length})` : ""}
          </Button>
        )}
        {view === "list" && onBatchRelease && (
          <Button
            size="sm"
            variant="outline"
            disabled={selectionPlan.ids.length === 0 || bulkReleasing}
            onClick={handleBatchReleaseClick}
          >
            <Send className="size-3" />
            批量公布{" "}
            {selectionPlan.ids.length > 0
              ? `(${selectionPlan.ids.length})`
              : ""}
          </Button>
        )}
      </div>

      <ReleaseConfirmDialog
        open={listConfirmPlan !== null}
        onOpenChange={(open) => !open && setListConfirmPlan(null)}
        plan={listConfirmPlan ?? selectionPlan}
        title={`公布选中的 ${(listConfirmPlan ?? selectionPlan).ids.length} 份成绩？`}
        scope="你勾选的提交里能公布的"
        onConfirm={(ids) => {
          setListConfirmPlan(null);
          if (onBatchRelease) void onBatchRelease(ids);
        }}
      />

      {loadError ? (
        <div role="alert" className="flex flex-col items-center gap-2 rounded-xl border border-danger/30 bg-danger-soft px-4 py-8 text-center" data-testid="submissions-load-error">
          <AlertCircle className="size-5 text-danger" aria-hidden="true" />
          <p className="text-[13px] font-semibold text-danger">提交列表没加载出来</p>
          <p className="text-[12px] text-ink-3">现在看不到各组份数和谁没交，重试后再处理。</p>
          {onRetryLoad && (
            <Button size="sm" variant="outline" className="bg-surface" onClick={onRetryLoad}>
              <RotateCcw className="size-3" />
              重试
            </Button>
          )}
        </div>
      ) : view === "groups" ? (
        <ProgressBoard
          rows={boardRows}
          filtered={query.trim().length > 0}
          activeGroup={activeGroup}
          onActiveGroupChange={setActiveGroup}
          onOpenGrading={onOpenGrading}
          onGradeQueue={onBulkGrade}
          onRetryGrade={onRetryGrade ? handleRowRetryGrade : undefined}
          onRelease={onRelease ? handleRowRelease : undefined}
          onReleaseGroup={onBatchRelease}
          releasingId={releasingId}
          retryingId={retryingId}
          bulkReleasing={bulkReleasing}
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface">
          <div className="overflow-x-auto">
            <div className={TABLE_MIN_WIDTH}>
              {/* Header row */}
              <div
                className={`grid ${TABLE_GRID_COLS} items-center gap-3 border-b border-line bg-paper-alt px-4 py-2 text-[10.5px] font-semibold uppercase tracking-[0.8px] text-ink-5`}
              >
                <div className="flex items-center justify-center">
                  <Checkbox
                    checked={allEligibleSelected}
                    onCheckedChange={toggleSelectAll}
                    aria-label="全选未批改"
                    disabled={eligibleRows.length === 0}
                  />
                </div>
                <div>学生 / 用时</div>
                <div>状态</div>
                <div>分析</div>
                <div className="text-right">教师分</div>
                <div className="text-right">AI 初判</div>
                <div>分差</div>
                <div>提交时间</div>
                <div className="text-right">操作</div>
              </div>

              {loading ? (
                <div className="py-10 text-center text-sm text-ink-4">加载中...</div>
              ) : visibleRows.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-10 text-center">
                  <AlertCircle className="size-7 text-ink-5" />
                  <p className="text-sm text-ink-4">
                    {rows.length === 0 ? "暂无提交记录" : "无匹配的记录"}
                  </p>
                </div>
              ) : useVirtual ? (
                <div
                  ref={scrollerRef}
                  // contain: strict 不按内容算高，要写死高度，只写最大高度就塌成 0；超过 50 行才走这里，总比 640 高
                  className="h-[640px] overflow-y-auto"
                  style={{ contain: "strict" }}
                >
                  <div
                    style={{
                      height: `${virtualizer.getTotalSize()}px`,
                      position: "relative",
                      width: "100%",
                    }}
                  >
                    {virtualizer.getVirtualItems().map((vi) => {
                      const row = visibleRows[vi.index];
                      return (
                        <div
                          key={row.id}
                          style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            width: "100%",
                            transform: `translateY(${vi.start}px)`,
                          }}
                        >
                          <SubmissionRow
                            row={row}
                            index={vi.index}
                            selected={selected.has(row.id)}
                            onToggleSelect={toggleSelect}
                            onOpenGrading={onOpenGrading}
                            onRelease={handleRowRelease}
                            onRetryGrade={handleRowRetryGrade}
                            releasingId={releasingId}
                            retryingId={retryingId}
                            height={ROW_HEIGHT}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div>
                  {visibleRows.map((row, idx) => (
                    <SubmissionRow
                      key={row.id}
                      row={row}
                      index={idx}
                      selected={selected.has(row.id)}
                      onToggleSelect={toggleSelect}
                      onOpenGrading={onOpenGrading}
                      onRelease={handleRowRelease}
                      onRetryGrade={handleRowRetryGrade}
                      releasingId={releasingId}
                      retryingId={retryingId}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between border-t border-line bg-paper-alt px-4 py-2 text-[11.5px] text-ink-5">
            <span>
              显示 {visibleRows.length} 条 · 共 {rows.length} 份
              {useVirtual && (
                <span className="ml-2 text-[10px] text-brand">虚拟化</span>
              )}
            </span>
            {selected.size > 0 && (
              <span className="text-ink-3">
                已选 <b className="text-ink">{selected.size}</b> 项
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

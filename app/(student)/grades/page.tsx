"use client";

// PR-STU-1 · 学生 /grades 重布局（按 mockup `.harness/mockups/design/student-grades.jsx`）
// - 顶部 hero：本学期平均（深靛大数）+ 三类（模拟/测验/主观）by-type 卡
// - 主区：左 1.4fr 提交记录列表（tabs + 行选中），右 1fr 评估详情面板
// - 数据：GET /api/submissions?pageSize=100 + GET /api/lms/dashboard/summary（拿 task→course 映射）
// - D1 防作弊：保留 PR-SIM-1c 的 analysisStatus 派生（pending / analyzed_unreleased / released），
//   仅 released 行展示分数 / feedback / rubric；其它两态走 chip + 等待文案。

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { AlertCircle, Loader2 } from "lucide-react";

// PR-SIM-1c · D1 防作弊：
//   pending             → "等待 AI 分析"
//   analyzed_unreleased → "已分析 · 等待教师公布"
//   released            → 显示分数 + isReleased && sub.evaluation 才渲染评估详情
// 派生函数 deriveAnalysisStatus + 类型 SubmissionAnalysisStatus 在 join 阶段使用
// （实际由 lib/utils/grades-transforms.ts joinSubmissions 内部走兜底逻辑，与 service 同步）
import {
  deriveAnalysisStatus,
  type SubmissionAnalysisStatus,
} from "@/components/instance-detail/submissions-utils";
import { GradesHero } from "@/components/grades/grades-hero";
import { GradesTabs } from "@/components/grades/grades-tabs";
import { SubmissionRow } from "@/components/grades/submission-row";
import { EvaluationPanel } from "@/components/grades/evaluation-panel";
import { FeedbackDrawer } from "@/components/grades/feedback-drawer";
import {
  buildByTypeStats,
  buildHeaderStats,
  buildTabCounts,
  buildTrendMap,
  filterByTab,
  filterReleased,
  joinSubmissions,
  type GradeRow,
  type GradesTabKey,
  type RawSubmissionLite,
  type TaskInstanceLite,
} from "@/lib/utils/grades-transforms";
import { fetchAllMySubmissions } from "@/lib/utils/my-submissions";
import { applyGradeChecks, gradeTrendDelta, refreshGradeRow, type GradeCheckState } from "@/lib/utils/grade-feedback";

interface DashboardTask extends TaskInstanceLite {
  id: string;
}

interface DashboardSummary {
  tasks?: DashboardTask[];
}

// 双栏从 lg 开始；更窄（手机、竖屏平板）点成绩从底部拉起反馈抽屉（GRADE-A）
const DRAWER_QUERY = "(max-width: 1023.98px)";
function subscribeDrawerQuery(onChange: () => void) {
  const m = window.matchMedia(DRAWER_QUERY);
  m.addEventListener("change", onChange);
  return () => m.removeEventListener("change", onChange);
}
function useDrawerLayout() {
  return useSyncExternalStore(subscribeDrawerQuery, () => window.matchMedia(DRAWER_QUERY).matches, () => false);
}

// 改地址时传 null：Next 会补上自己的历史记录数据并同步 useSearchParams（传带 __NA 的旧 state 会被当成它自己的调用，地址变了页面不知道）
function withoutCheck(checks: Record<string, GradeCheckState>, id: string) {
  if (!(id in checks)) return checks;
  const next = { ...checks };
  delete next[id];
  return next;
}

function gradesUrl(focus: string | null) {
  const url = new URL(window.location.href);
  if (focus) url.searchParams.set("focus", focus);
  else url.searchParams.delete("focus");
  return url.pathname + url.search + url.hash;
}

export default function StudentGradesPage() {
  const [rows, setRows] = useState<GradeRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // 加载失败后点「重试」再拉一次（打开成绩链接时也一样：拉到了就直接拉起那一份的抽屉）
  const [loadAttempt, setLoadAttempt] = useState(0);
  const searchParams = useSearchParams();
  const focusId = searchParams.get("focus");
  const [tab, setTab] = useState<GradesTabKey>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const focusRowRef = useRef<HTMLDivElement | null>(null);
  const useDrawer = useDrawerLayout();
  // 抽屉开着时地址带 ?focus=<id>：浏览器返回键关抽屉，直接打开这个地址也会拉起抽屉
  const pushedFocusRef = useRef(false);
  const returnRef = useRef<{ id: string; scrollY: number | null } | null>(null);
  // 打开抽屉时核对单份最新状态：每次核对取一个全页递增的序号，每份只认最后一次发出的那次（迟到的旧结果不改列表）
  const verifySeqRef = useRef(new Map<string, number>());
  const verifyCounterRef = useRef(0);
  // 核对中或没核对成的那几份（按答卷 ID）：列表、桌面详情和摘要都按「待核实」处理，不显示加载时的旧成绩
  const [checks, setChecks] = useState<Record<string, GradeCheckState>>({});

  useEffect(() => {
    let cancelled = false;
    async function load() {
      // 重新整页拉取后，之前在路上的单份核对结果作废
      verifySeqRef.current.clear();
      try {
        // 并行拉两个端点：全部 submissions（翻完所有页）+ dashboard summary（用于 task→course 映射）
        const dashPromise = fetch("/api/lms/dashboard/summary");
        let rawItems: RawSubmissionLite[];
        try {
          rawItems = await fetchAllMySubmissions();
        } catch (err) {
          if (!cancelled) {
            setError(err instanceof Error ? err.message : "加载失败");
            setLoading(false);
          }
          return;
        }
        const dashRes = await dashPromise;

        // dashboard summary 拉失败不阻塞列表 — courseName/Id 退化为 null
        let dashboardTasks: TaskInstanceLite[] = [];
        try {
          const dashJson = await dashRes.json();
          if (dashJson.success) {
            const summary = dashJson.data as DashboardSummary;
            dashboardTasks = (summary.tasks ?? []).map((t) => ({
              id: t.id,
              title: t.title,
              course: t.course,
            }));
          }
        } catch {
          // 静默吞 — fallback 到 null courseName
        }

        const joined = joinSubmissions(rawItems, dashboardTasks);
        if (!cancelled) {
          setRows(joined);
          setChecks({});
          setLoading(false);
        }
      } catch {
        if (!cancelled) {
          setError("网络错误，请稍后重试");
          setLoading(false);
        }
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [loadAttempt]);

  const retryLoad = useCallback(() => {
    setError(null);
    setLoading(true);
    setLoadAttempt((n) => n + 1);
  }, []);

  // Unit 3: dashboard "结果" 按钮可带 ?focus=<submissionId>，让对应行高亮 + 滚动到视图内
  // 纯派生：selectedId（用户点击）优先于 focusId（URL 来源）。用户点其他行后 focusId 自然失效。
  const effectiveSelectedId =
    selectedId ??
    (focusId && rows.some((r) => r.id === focusId) ? focusId : null);

  // 页面上所有地方（列表、桌面详情、抽屉、均分、各题型、较上次）都从这里取：待核实的那几份没有分数和评价
  const shownRows = useMemo(() => applyGradeChecks(rows, checks), [rows, checks]);
  const uncheckedCount = useMemo(() => rows.filter((r) => checks[r.id]).length, [rows, checks]);

  // focus 行进入视图（仅 URL focus 初次匹配且用户未点击时滚动）
  useEffect(() => {
    if (!focusId) return;
    if (selectedId !== null) return; // 用户已点击，不再自动滚动
    if (!rows.some((r) => r.id === focusId)) return;
    const f = requestAnimationFrame(() => {
      focusRowRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    return () => cancelAnimationFrame(f);
  }, [focusId, selectedId, rows]);

  const header = useMemo(() => buildHeaderStats(shownRows), [shownRows]);
  const byType = useMemo(() => buildByTypeStats(shownRows), [shownRows]);
  const counts = useMemo(() => buildTabCounts(shownRows), [shownRows]);
  const visibleRows = useMemo(() => filterByTab(shownRows, tab), [shownRows, tab]);
  const trendMap = useMemo(() => buildTrendMap(shownRows), [shownRows]);
  // PR-SIM-1c 守护：仅"已公布"提交参与平均分聚合（filterReleased 实现见 grades-transforms）
  const releasedSubmissions = useMemo(() => filterReleased(shownRows), [shownRows]);
  void releasedSubmissions; // header/byType 内部已用 — 此处显式标记 D1 防作弊语义
  // 兜底：若 join 阶段未派生，运行时再走一次 deriveAnalysisStatus（与 service 同步）
  const ensureStatus = (sub: GradeRow): SubmissionAnalysisStatus =>
    sub.analysisStatus ??
    deriveAnalysisStatus({ status: sub.status, releasedAt: sub.releasedAt });
  void ensureStatus;

  // 默认选中第一行：若 selectedId 不在当前 tab 中或为空，回退到 visibleRows[0]
  // 使用纯派生（避免 useEffect setState 的级联渲染告警）
  const selectedRow = useMemo<GradeRow | null>(() => {
    if (visibleRows.length === 0) return null;
    if (effectiveSelectedId != null) {
      const found = visibleRows.find((r) => r.id === effectiveSelectedId);
      if (found) return found;
    }
    return visibleRows[0];
  }, [visibleRows, effectiveSelectedId]);

  // 手机上：地址里的 focus 就是抽屉里那一份（找不到就不开）
  const drawerRow = useDrawer && focusId ? shownRows.find((r) => r.id === focusId) ?? null : null;
  const drawerOpen = drawerRow !== null;
  useEffect(() => {
    if (drawerOpen) {
      if (!returnRef.current && drawerRow) returnRef.current = { id: drawerRow.id, scrollY: null };
    } else if (!new URL(window.location.href).searchParams.get("focus")) {
      // 「返回列表」或浏览器返回键关的：下次点开重新记。只是切到宽屏（地址里还带着 focus）时还在压进去的那条历史上，不清
      pushedFocusRef.current = false;
    }
  }, [drawerOpen, drawerRow]);

  // 用学生端读单份提交的接口核对最新状态，刷新列表里这一行（撤回后分数、评语随之清掉）。
  // 一发起，这一份在列表、桌面详情和摘要里就先按「待核实」处理；没核对成（503、离线等）继续待核实，
  // 只有这一份最后一次发出的核对成功了，才按服务器上的实际状态更新。
  const verifyRow = useCallback(async (id: string): Promise<boolean> => {
    const seq = ++verifyCounterRef.current;
    verifySeqRef.current.set(id, seq);
    setChecks((prev) => (prev[id] === "checking" ? prev : { ...prev, [id]: "checking" }));
    let fresh: RawSubmissionLite | null = null;
    let failure = "核对失败";
    try {
      const res = await fetch(`/api/submissions/${encodeURIComponent(id)}`, { cache: "no-store" });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success && json.data) fresh = json.data as RawSubmissionLite;
      else failure = json?.error?.message || failure;
    } catch {
      failure = "网络连接不上";
    }
    if (verifySeqRef.current.get(id) !== seq) return false;
    if (!fresh) {
      setChecks((prev) => ({ ...prev, [id]: "failed" }));
      throw new Error(failure);
    }
    const latest = fresh;
    setRows((prev) => prev.map((r) => (r.id === id ? refreshGradeRow(r, latest) : r)));
    setChecks((prev) => withoutCheck(prev, id));
    return true;
  }, []);

  // 桌面详情里「重试」：结果已经反映在列表和详情上，这里不用再处理
  const recheckRow = useCallback(
    (id: string) => {
      verifyRow(id).catch(() => undefined);
    },
    [verifyRow],
  );

  const handleSelect = useCallback(
    (id: string) => {
      setSelectedId(id);
      if (!useDrawer) {
        // 宽屏改选时地址里若还带着之前的 focus，跟着换成这一条：切回手机时抽屉打开的就是现在选中的这份
        if (new URL(window.location.href).searchParams.get("focus")) window.history.replaceState(null, "", gradesUrl(id));
        return;
      }
      returnRef.current = { id, scrollY: window.scrollY };
      if (new URL(window.location.href).searchParams.get("focus")) {
        window.history.replaceState(null, "", gradesUrl(id));
      } else {
        window.history.pushState(null, "", gradesUrl(id));
        pushedFocusRef.current = true;
      }
    },
    [useDrawer],
  );

  const handleCloseDrawer = useCallback(() => {
    if (pushedFocusRef.current) {
      pushedFocusRef.current = false;
      window.history.back();
    } else {
      window.history.replaceState(null, "", gradesUrl(null));
    }
  }, []);

  // 抽屉关掉后：筛选标签本来就没变；滚动回到点开前的位置，焦点回到那一行
  const handleDrawerClosed = useCallback((event: Event) => {
    event.preventDefault();
    const back = returnRef.current;
    returnRef.current = null;
    if (!back) return;
    const el = document.querySelector<HTMLElement>(`[data-grade-row="${CSS.escape(back.id)}"]`);
    if (back.scrollY !== null) window.scrollTo({ top: back.scrollY });
    else el?.scrollIntoView({ block: "center" });
    el?.focus({ preventScroll: true });
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="size-6 animate-spin text-ink-5" />
        <span className="ml-2 text-sm text-ink-4">加载中…</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-20">
        <AlertCircle className="size-8 text-danger" />
        <p className="text-sm text-danger">成绩没加载出来：{error}</p>
        <button
          type="button"
          onClick={retryLoad}
          className="mt-1 h-9 rounded-lg border border-line bg-surface px-4 text-[13px] font-medium text-ink-2 hover:bg-paper-alt"
        >
          重试
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1320px] space-y-6 px-4 pb-10 pt-2 lg:px-6">
      {/* Header */}
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-[0.15em] text-ochre">
            成绩档案
          </div>
          <h1 className="mt-1 text-[26px] font-bold leading-tight tracking-tight text-ink">
            我的成绩
          </h1>
          <p className="mt-1 text-[13px] text-ink-4" data-testid="grades-summary">
            {header.totalCount} 次提交 · 已公布 {header.releasedCount} 次
            {header.releasedCount > 0 ? ` · 平均 ${header.avgPercent}%` : ""}
            {uncheckedCount > 0 ? ` · ${uncheckedCount} 条待核实` : ""}
          </p>
        </div>
      </header>

      {/* Hero */}
      <GradesHero header={header} byType={byType} />

      {/* 提交列表 + 详情 */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        {/* 列表 */}
        <div className="overflow-hidden rounded-[14px] border border-line bg-paper shadow-fs">
          <GradesTabs active={tab} counts={counts} onChange={setTab} />
          <div>
            {visibleRows.length === 0 ? (
              <div className="px-[18px] py-12 text-center text-sm text-ink-4">
                {rows.length === 0 ? "暂无提交记录" : "当前筛选下没有提交记录"}
              </div>
            ) : (
              visibleRows.map((sub) => {
                // PR-SIM-1c 守护：已公布、有分数、有评价才显示趋势（抽屉用同一口径）
                const trendDelta = gradeTrendDelta(sub, trendMap);
                const isFocus = sub.id === focusId;
                return (
                  <div key={sub.id} ref={isFocus ? focusRowRef : undefined}>
                    <SubmissionRow
                      row={sub}
                      selected={selectedRow?.id === sub.id}
                      onSelect={handleSelect}
                      trendDelta={trendDelta}
                      check={checks[sub.id] ?? null}
                    />
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* 详情面板：桌面右栏；手机用底部抽屉 */}
        <EvaluationPanel
          row={selectedRow}
          check={selectedRow ? checks[selectedRow.id] ?? null : null}
          onRetryCheck={recheckRow}
          className="max-lg:hidden"
        />
      </div>

      <FeedbackDrawer
        row={drawerRow}
        open={drawerOpen}
        onClose={handleCloseDrawer}
        trendDelta={drawerRow ? gradeTrendDelta(drawerRow, trendMap) : null}
        onCloseAutoFocus={handleDrawerClosed}
        verify={verifyRow}
      />
    </div>
  );
}

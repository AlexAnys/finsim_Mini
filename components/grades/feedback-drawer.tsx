"use client";

// 学生手机 /grades 反馈抽屉（GRADE-A）：点一条成绩从底部拉起。
// 首屏按图稿：题型/课程、任务名、批改时间；分数与得分率（较上次同类）；AI 评语；最值得先练这一项（含评分依据原话）；
// 其余评分维度。底部「展开维度与 N 条对话」「回到列表」（手机 375/390 宽一行放得下，完整说明给读屏）。
// 未公布的成绩只显示状态，不显示分数、评语和证据（数据本来也没下发）。没有核对过的原话就不显示依据，不编。
// 每次打开（含重新打开）先只显示抽屉框架，用学生端读单份提交的接口核对这一份的最新状态，核对完才显示分数和评语：
// 列表是进页面时拉的，之后老师撤回或改了分，不能拿旧数据给学生看。核对不了就不显示详情，给「重试」。
// 核对一发起，页面就把这一份在列表、桌面详情和摘要里也标成「待核实」（见 grades/page.tsx 的 verifyRow）。

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ChevronDown, ChevronUp, Clock3, FileText, HelpCircle, Loader2, MessageSquare, Target, X } from "lucide-react";
import { Sheet, SheetClose, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { EvaluationDetails, LatePenaltyNote } from "@/components/grades/evaluation-panel";
import { buildGradeFeedback, type FeedbackDimension, type FeedbackEvidence } from "@/lib/utils/grade-feedback";
import { scoreTone, type GradeRow, type GradesTaskType } from "@/lib/utils/grades-transforms";
import { buildLatePenaltyDisplay } from "@/lib/utils/late-penalty";

const TYPE_TONE: Record<GradesTaskType, { label: string; short: string; chip: string; icon: React.ComponentType<{ className?: string }> }> = {
  simulation: { label: "模拟对话", short: "模拟", chip: "bg-sim-soft text-sim border-sim/20", icon: MessageSquare },
  quiz: { label: "测验", short: "测验", chip: "bg-quiz-soft text-quiz border-quiz/20", icon: HelpCircle },
  subjective: { label: "主观题", short: "主观题", chip: "bg-subj-soft text-subj border-subj/20", icon: FileText },
};

const SCORE_TEXT = { success: "text-success", primary: "text-brand", warn: "text-warn", danger: "text-danger", muted: "text-ink-5" } as const;
const SCORE_BAR = { success: "bg-success", primary: "bg-brand", warn: "bg-warn", danger: "bg-danger", muted: "bg-line" } as const;

function barClass(ratio: number) {
  return ratio >= 0.9 ? "bg-success" : ratio >= 0.7 ? "bg-brand" : "bg-warn";
}

const pad = (n: number) => String(n).padStart(2, "0");
function formatDateTime(iso: string | null) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function formatTime(iso: string | null) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface FeedbackDrawerProps {
  row: GradeRow | null;
  open: boolean;
  onClose: () => void;
  /** 和上一次已公布的同类型成绩比，得分率差几个百分点（列表里的同一个数）；没有可比的为 null */
  trendDelta?: number | null;
  /**
   * 核对这一份的最新状态并刷新列表里那一行。返回 false 表示这次核对已被更新的一次取代（结果不用）；
   * 核对失败就抛错。
   */
  verify: (id: string) => Promise<boolean>;
  /** 关闭后焦点回到哪里由页面决定（回到点开的那一行） */
  onCloseAutoFocus?: (event: Event) => void;
}

export function FeedbackDrawer({ row, open, onClose, trendDelta = null, onCloseAutoFocus, verify }: FeedbackDrawerProps) {
  return (
    <Sheet open={open && !!row} onOpenChange={(next) => { if (!next) onClose(); }}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        aria-describedby={undefined}
        onCloseAutoFocus={onCloseAutoFocus}
        data-testid="grade-feedback-drawer"
        className="max-h-[92dvh] gap-0 rounded-t-[18px] border-line bg-paper p-0 data-[state=closed]:duration-150 data-[state=open]:duration-200 lg:hidden"
      >
        {row && <DrawerBody key={row.id} row={row} trendDelta={trendDelta} verify={verify} />}
      </SheetContent>
    </Sheet>
  );
}

function DrawerBody({ row, trendDelta, verify }: { row: GradeRow; trendDelta: number | null; verify: (id: string) => Promise<boolean> }) {
  // 抽屉每次打开都重新挂载：先核对，核对完才显示详情；关掉或换一条后，迟到的结果不再用。
  // 在绘制前发起：遮罩下的列表这一帧就已经是「待核实」，不会先闪出旧分数
  const [check, setCheck] = useState<"checking" | "ok" | "failed">("checking");
  const [checkAttempt, setCheckAttempt] = useState(0);
  useLayoutEffect(() => {
    let cancelled = false;
    verify(row.id).then(
      (applied) => {
        if (!cancelled && applied) setCheck("ok");
      },
      () => {
        if (!cancelled) setCheck("failed");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [row.id, checkAttempt, verify]);
  const retryCheck = () => {
    setCheck("checking");
    setCheckAttempt((n) => n + 1);
  };

  const built = useMemo(() => buildGradeFeedback(row), [row]);
  const view = check === "ok" ? built : null;
  const released = view?.released === true;
  // 迟交扣分：分数下面说明扣了多少，否则维度合计和最终分对不上（只在已公布时）
  const latePenalty = useMemo(() => (released ? buildLatePenaltyDisplay(row.evaluation) : null), [released, row.evaluation]);
  const [expanded, setExpanded] = useState(false);
  const [jumpTo, setJumpTo] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const transcriptId = `grade-transcript-${row.id}`;
  const detailsId = `grade-details-${row.id}`;

  // 展开后滚到「全部维度与对话」开头
  useEffect(() => {
    if (!jumpTo) return;
    const f = requestAnimationFrame(() => {
      document.getElementById(jumpTo)?.scrollIntoView({ behavior: "smooth", block: "start" });
      setJumpTo(null);
    });
    return () => cancelAnimationFrame(f);
  }, [jumpTo]);

  const taskType = (row.taskType as GradesTaskType) in TYPE_TONE ? (row.taskType as GradesTaskType) : "simulation";
  const tone = TYPE_TONE[taskType];
  const TypeIcon = tone.icon;
  const gradedAt = formatDateTime(row.gradedAt);

  const toggleFull = () => {
    if (expanded) {
      setExpanded(false);
      scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    } else {
      setExpanded(true);
      setJumpTo(detailsId);
    }
  };
  // 按钮上写短的（常用手机宽度一行放得下，动作和对象都看得见）；完整说明挂在 aria-describedby 上给读屏
  const expandLabel = !view?.released
    ? ""
    : expanded
      ? "收起"
      : view.messageCount > 0
        ? `展开维度与 ${view.messageCount} 条对话`
        : "展开维度与评语";
  const expandHint = !view?.released
    ? ""
    : expanded
      ? "收起全部评分维度和对话，回到首屏"
      : view.messageCount > 0
        ? `展开后显示全部评分维度、完整评语和 ${view.messageCount} 条对话记录`
        : "展开后显示全部评分维度和完整评语";
  const expandHintId = `grade-expand-hint-${row.id}`;

  return (
    <>
      <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-line" aria-hidden="true" />
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4 pt-2">
        {/* 题型 / 课程、任务名、批改时间、关闭 */}
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium ${tone.chip}`}>
                <TypeIcon className="size-3" aria-hidden="true" />
                {tone.label}
              </span>
              {row.courseName && (
                <span className="inline-block max-w-full truncate rounded-md border border-line bg-surface px-1.5 py-0.5 text-[10.5px] text-ink-3">
                  {row.courseName}
                </span>
              )}
            </div>
            <SheetTitle className="mt-1.5 break-words text-[16px] font-bold leading-snug tracking-tight text-ink">
              {row.instanceTitle || row.taskName}
            </SheetTitle>
            {released && gradedAt && <p className="mt-0.5 text-[11.5px] text-ink-4">{gradedAt} 批改</p>}
          </div>
          <SheetClose
            className="grid size-8 shrink-0 place-items-center rounded-full border border-line bg-surface text-ink-3 hover:bg-paper-alt"
            aria-label="关闭"
          >
            <X className="size-4" aria-hidden="true" />
          </SheetClose>
        </div>

        {view === null ? (
          check === "failed" ? (
            <div className="mt-4 rounded-lg border border-line bg-surface px-3.5 py-3 text-[12.5px] leading-relaxed text-ink-3" role="status" data-testid="drawer-check-failed">
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-danger" aria-hidden="true" />
                <span>待核实：暂时核对不了这条成绩的最新状态，先不显示分数和评语。</span>
              </div>
              <Button variant="outline" size="sm" className="mt-2.5" onClick={retryCheck}>
                重试
              </Button>
            </div>
          ) : (
            <div className="mt-4 flex items-center gap-2 text-[12.5px] text-ink-4" role="status" data-testid="drawer-checking">
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              待核实：正在核对这条成绩的最新状态…
            </div>
          )
        ) : view.released ? (
          <>
            <ScoreBlock
              score={view.score}
              maxScore={view.maxScore}
              percent={view.percent}
              trend={trendDelta != null && trendDelta !== 0 ? { delta: trendDelta, label: tone.short } : null}
            />
            {latePenalty && <LatePenaltyNote penalty={latePenalty} className="mt-3" />}

            {view.feedback && (
              <section
                className="mt-3 rounded-lg border-l-[3px] bg-ochre-soft px-3.5 py-2.5"
                style={{ borderLeftColor: "var(--fs-accent)" }}
                aria-label="AI 评语"
                data-testid="drawer-feedback"
              >
                <h3 className="mb-1 text-[11px] font-semibold tracking-[0.05em] text-ochre">AI 评语</h3>
                <p className={`whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink-2 ${expanded ? "" : "line-clamp-3"}`}>
                  {view.feedback}
                </p>
              </section>
            )}

            {view.priority && <PriorityBlock dim={view.priority} expanded={expanded} />}

            {view.others.length > 0 && (
              <section className="mt-3" aria-label={view.priority ? "其余评分维度" : "各维度得分"} data-testid="drawer-others">
                <h3 className="mb-1.5 flex items-baseline justify-between text-[11.5px] font-semibold text-ink-3">
                  {view.priority ? "其余评分维度" : "各维度得分"}
                  {view.priority && <span className="text-[11px] font-normal text-ink-5">另外 {view.others.length} 项</span>}
                </h3>
                <ul className="grid grid-cols-2 gap-2">
                  {view.others.map((d) => (
                    <li key={d.id} className="min-w-0 rounded-lg border border-line bg-surface px-3 py-2">
                      <div className={`break-words text-[12px] leading-snug text-ink-3 ${expanded ? "" : "line-clamp-2"}`}>{d.name}</div>
                      <div className="mt-0.5 font-mono text-[15px] font-bold text-ink">
                        {d.score}
                        <span className="text-[11px] font-medium text-ink-5"> / {d.maxScore}</span>
                      </div>
                      <div className="mt-1 h-1 overflow-hidden rounded-sm bg-line-2">
                        <div className={`h-full rounded-sm ${barClass(d.ratio)}`} style={{ width: `${Math.round(d.ratio * 100)}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {view.quiz && (
              <section className="mt-3 rounded-lg border border-line bg-surface px-3.5 py-3" aria-label="答题情况" data-testid="drawer-quiz">
                <div className="flex items-baseline justify-between gap-3 text-[13px] text-ink-2">
                  <span>答对</span>
                  <span className="font-mono text-[15px] font-bold text-ink">
                    {view.quiz.correct}
                    <span className="text-[11px] font-medium text-ink-5">/{view.quiz.total} 题</span>
                  </span>
                </div>
                {(view.weakestTopic || view.quiz.firstWrong) && (
                  <p className="mt-1.5 flex items-start gap-1.5 text-[12px] leading-relaxed text-ink-3">
                    <Target className="mt-0.5 size-3.5 shrink-0 text-ochre" aria-hidden="true" />
                    最值得先练：{view.weakestTopic ?? `第 ${view.quiz.firstWrong} 题`}
                  </p>
                )}
              </section>
            )}

            {expanded && (
              <section id={detailsId} className="mt-5 scroll-mt-2 border-t border-dashed border-line pt-3" aria-label="全部维度与对话">
                <h3 className="text-[11px] font-semibold tracking-[0.05em] text-ink-5">全部维度与对话</h3>
                <EvaluationDetails row={row} showFeedback={false} transcriptId={transcriptId} className="pt-2 text-[13px]" />
              </section>
            )}
          </>
        ) : view.state === "failed" ? (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-danger/20 bg-danger-soft px-3.5 py-3 text-[12.5px] leading-relaxed text-danger">
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>AI 批改暂未完成，老师会处理后再公布成绩。</span>
          </div>
        ) : (
          <div className="mt-4 flex items-start gap-2 rounded-lg border border-ochre/20 bg-ochre-soft px-3.5 py-3 text-[12.5px] leading-relaxed text-ochre" data-testid="drawer-unreleased">
            <Clock3 className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>
              {view.state === "waiting_release"
                ? "已批改，等老师公布后就能看到分数、评语和评分依据。"
                : "正在批改，批改完、老师公布后就能看到分数和评语。"}
            </span>
          </div>
        )}
      </div>

      <div className={`grid shrink-0 gap-2 border-t border-line bg-paper px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 ${released ? "grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]" : "grid-cols-1"}`}>
        {released && (
          <Button
            variant="outline"
            size="lg"
            className="min-w-0 px-3"
            onClick={toggleFull}
            aria-expanded={expanded}
            aria-controls={expanded ? detailsId : undefined}
            aria-describedby={expandHintId}
            data-testid="drawer-expand"
          >
            {expanded ? <ChevronUp className="size-4" aria-hidden="true" /> : <ChevronDown className="size-4" aria-hidden="true" />}
            <span className="truncate">{expandLabel}</span>
          </Button>
        )}
        {released && (
          <span id={expandHintId} className="sr-only">
            {expandHint}
          </span>
        )}
        <SheetClose asChild>
          <Button size="lg">回到列表</Button>
        </SheetClose>
      </div>
    </>
  );
}

function ScoreBlock({
  score,
  maxScore,
  percent,
  trend,
}: {
  score: number;
  maxScore: number | null;
  percent: number | null;
  trend: { delta: number; label: string } | null;
}) {
  const tone = scoreTone(percent);
  return (
    <div className="mt-3 flex items-end gap-3.5 border-t border-dashed border-line pt-3" data-testid="drawer-score">
      <div className="flex shrink-0 items-baseline gap-1">
        <span className={`font-mono text-[38px] font-bold leading-none tracking-[-0.04em] ${SCORE_TEXT[tone]}`}>{score}</span>
        {maxScore != null && <span className="font-mono text-sm text-ink-4">/ {maxScore}</span>}
      </div>
      <div className="mb-0.5 min-w-0 flex-1">
        {percent != null && (
          <>
            <div className="flex items-center justify-between gap-2 text-[11.5px] text-ink-4">
              <span>得分率 {percent}%</span>
              {trend && (
                <span
                  className={`shrink-0 rounded-full px-1.5 py-px text-[11px] font-medium ${trend.delta > 0 ? "bg-success-soft text-success" : "bg-danger-soft text-danger"}`}
                  data-testid="drawer-trend"
                >
                  较上次{trend.label} {trend.delta > 0 ? "+" : ""}
                  {trend.delta}
                </span>
              )}
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-sm bg-line-2">
              <div className={`h-full rounded-sm ${SCORE_BAR[tone]}`} style={{ width: `${percent}%` }} />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function evidenceHeading(ev: FeedbackEvidence) {
  if (ev.turn != null) {
    const at = formatTime(ev.at);
    return `评分依据 · 第 ${ev.turn} 轮你的发言${at ? ` ${at}` : ""}`;
  }
  return ev.source ? `评分依据 · ${ev.source}` : "评分依据";
}

function PriorityBlock({ dim, expanded }: { dim: FeedbackDimension; expanded: boolean }) {
  const ev = dim.evidence?.[0];
  return (
    <section className="mt-3 rounded-lg border border-ochre/30 bg-surface px-3.5 py-3" aria-label="最值得先练这一项" data-testid="drawer-priority">
      <div className="flex items-center gap-1 text-[11.5px] font-semibold text-ochre">
        <Target className="size-3.5" aria-hidden="true" />
        最值得先练这一项
      </div>
      <div className="mt-1 flex items-baseline justify-between gap-3">
        <span className="min-w-0 break-words text-[14px] font-semibold leading-snug text-ink">{dim.name}</span>
        <span className="shrink-0 font-mono text-[15px] font-bold text-ink">
          {dim.score}
          <span className="text-[11px] font-medium text-ink-5"> / {dim.maxScore}</span>
        </span>
      </div>
      <div className="mt-1.5 h-1 overflow-hidden rounded-sm bg-line-2">
        <div className="h-full rounded-sm bg-ochre" style={{ width: `${Math.round(dim.ratio * 100)}%` }} />
      </div>
      {dim.comment && <p className={`mt-2 break-words text-[12.5px] leading-relaxed text-ink-3 ${expanded ? "" : "line-clamp-2"}`}>{dim.comment}</p>}

      {ev ? (
        <figure className="mt-2.5 rounded-md border border-line-2 bg-paper-alt px-3 py-2" data-testid="drawer-evidence">
          <figcaption className="text-[10.5px] font-semibold text-ink-5">{evidenceHeading(ev)}</figcaption>
          <blockquote className={`mt-1 break-words text-[12.5px] leading-relaxed text-ink-2 ${expanded ? "" : "line-clamp-2"}`}>「{ev.text}」</blockquote>
          {ev.comment && <p className={`mt-0.5 break-words text-[11.5px] text-ink-4 ${expanded ? "" : "line-clamp-2"}`}>{ev.comment}</p>}
        </figure>
      ) : (
        <p className="mt-2 text-[11px] italic text-ink-5">这一项没有可展示的评分依据</p>
      )}
    </section>
  );
}

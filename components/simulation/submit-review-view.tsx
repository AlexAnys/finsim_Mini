"use client";

// 学生模拟对话「交卷预览」：点交卷先到这里看一遍，确认后才正式提交一次。
// 这里只读草稿：返回修改、去回复、调整配置都回到对话页，内容不丢、不消耗提交次数。

import { useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Clock3,
  CornerDownLeft,
  Loader2,
  MessageSquare,
  SlidersHorizontal,
} from "lucide-react";
import { RunnerTopbar } from "@/components/runner/runner-topbar";
import {
  allocationMatchesLastSent,
  allocationTotals,
  buildSubmitReview,
  type AttemptStatus,
  type ReviewMessage,
} from "@/lib/simulation/submit-review";
import { CARD_STATUS_LABELS, type SpendingCardAnswer } from "@/lib/student-card/spending";

interface AllocationSection {
  label: string;
  items: Array<{ label: string; value: number }>;
}

export interface SubmitReviewViewProps {
  taskName: string;
  messages: ReviewMessage[];
  isPreview: boolean;
  /** 新教学模式「AI 访谈学生」：对方是访谈者，不叫客户 */
  interviewer: boolean;
  /** 资产配置（任务没有或不显示时为空） */
  allocations: AllocationSection[];
  /** 已经发给客户的配置版本 */
  sentAllocations: Array<{ turn: number; allocations: Array<{ label: string; value: number }> }>;
  maxAllocationSends: number;
  /** 学生作答卡（消费优化卡）；没有就是 null */
  card: {
    answer: SpendingCardAnswer;
    clientName: string;
    maxSends: number;
    /** 项数不合老师要求时的提示；卡片暂停使用时不卡交卷，传 undefined */
    issue?: string;
  } | null;
  attempts: AttemptStatus | null;
  attemptsLoading: boolean;
  submitting: boolean;
  submitError: string | null;
  onBack: () => void;
  onReply: () => void;
  onAdjust: () => void;
  onConfirm: () => void;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}

function SectionTitle({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="mb-2.5 flex items-center justify-between gap-2">
      <h2 className="text-[11px] font-semibold tracking-[0.08em] text-ink-5">{children}</h2>
      {right}
    </div>
  );
}

export function SubmitReviewView({
  taskName,
  messages,
  isPreview,
  interviewer,
  allocations,
  sentAllocations,
  maxAllocationSends,
  card,
  attempts,
  attemptsLoading,
  submitting,
  submitError,
  onBack,
  onReply,
  onAdjust,
  onConfirm,
}: SubmitReviewViewProps) {
  const [showAll, setShowAll] = useState(false);
  const summary = buildSubmitReview(messages);
  const other = interviewer ? "访谈者" : "客户";
  const me = interviewer ? "你" : "你（理财顾问）";
  const blockedByCard = !!card?.issue;
  const blockedByAttempts = attempts?.exhausted === true;
  const canConfirm = summary.turns > 0 && !submitting && !blockedByCard && !blockedByAttempts;
  const totals = allocationTotals(allocations);
  const lastSent = sentAllocations[sentAllocations.length - 1];
  const matchesLastSent = allocationMatchesLastSent(allocations, lastSent?.allocations);
  const realMessages = messages.filter((m) => m.text.trim().length > 0);

  return (
    <div className="flex h-dvh flex-col" style={{ background: "var(--fs-bg)" }}>
      <RunnerTopbar
        onBack={onBack}
        backLabel="返回修改"
        title="交卷预览"
        subtitle={isPreview ? "预览模式 · 确认后只生成评估，不会产生提交" : "确认前可随时返回修改，不消耗提交次数"}
      />

      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[760px] space-y-3.5 px-4 py-5 md:space-y-4 md:px-6 md:py-8">
          {/* 任务名 + 提交状态 */}
          <section className="rounded-xl border border-line bg-surface px-4 py-4 shadow-fs md:px-5">
            <div className="text-[11px] font-semibold tracking-[0.08em] text-sim">模拟对话</div>
            <h1 className="mt-1 text-[18px] font-bold leading-snug tracking-tight text-ink md:text-[20px]">{taskName}</h1>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px]">
              <span className="inline-flex items-center gap-1 rounded-md bg-warn-soft px-2 py-0.5 font-medium text-warn">
                <Clock3 className="size-3" aria-hidden="true" />
                {isPreview ? "预览，不会提交" : "尚未交卷 · 草稿已自动保存"}
              </span>
              {!isPreview && (
                <span className="text-ink-4" data-testid="review-attempts">
                  {attemptsLoading ? "正在读取提交次数…" : attempts ? attempts.label : "提交次数暂时读不到，交卷时以系统为准"}
                </span>
              )}
            </div>
          </section>

          {/* 轮次与消息数 */}
          <section className="grid grid-cols-2 gap-3">
            <div className="rounded-xl border border-line bg-surface px-4 py-3 shadow-fs">
              <div className="text-[11px] text-ink-5">实际轮次</div>
              <div className="mt-1 font-mono text-[24px] font-bold leading-none text-ink" data-testid="review-turns">
                {summary.turns}
                <span className="ml-1 font-sans text-[12px] font-medium text-ink-4">轮</span>
              </div>
            </div>
            <div className="rounded-xl border border-line bg-surface px-4 py-3 shadow-fs">
              <div className="text-[11px] text-ink-5">对话消息</div>
              <div className="mt-1 font-mono text-[24px] font-bold leading-none text-ink" data-testid="review-messages">
                {summary.messageCount}
                <span className="ml-1 font-sans text-[12px] font-medium text-ink-4">条</span>
              </div>
            </div>
          </section>

          {/* 最近两次回答 + 客户末问 */}
          <section className="rounded-xl border border-line bg-surface px-4 py-4 shadow-fs md:px-5">
            <SectionTitle
              right={
                <button
                  type="button"
                  onClick={() => setShowAll((v) => !v)}
                  aria-expanded={showAll}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-brand hover:bg-brand-soft"
                >
                  {showAll ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                  {showAll ? "收起完整对话" : `查看完整对话（${summary.messageCount} 条）`}
                </button>
              }
            >
              最近两次回答
            </SectionTitle>

            {showAll ? (
              <ol className="space-y-2.5" aria-label="完整对话">
                {realMessages.map((m) => {
                  const mine = m.role === "student";
                  return (
                    <li key={m.id} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                      <div
                        className={`max-w-[85%] rounded-xl px-3 py-2 text-[13px] leading-relaxed ${
                          mine ? "rounded-br-sm bg-ink text-white" : "rounded-bl-sm border border-line bg-paper-alt text-ink-2"
                        }`}
                      >
                        <p className="whitespace-pre-wrap break-words">{m.text}</p>
                        <p className={`mt-1 text-[10.5px] ${mine ? "text-white/60" : "text-ink-5"}`}>
                          {mine ? me : other} · {formatTime(m.timestamp)}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ol>
            ) : summary.recentAnswers.length === 0 ? (
              <p className="text-[13px] text-ink-4">你还没有回答过，先回到对话再交卷。</p>
            ) : (
              <ol className="space-y-2.5" data-testid="review-recent-answers">
                {summary.recentAnswers.map(({ turn, message }) => (
                  <li key={message.id} className="rounded-lg border border-line-2 bg-paper-alt px-3.5 py-2.5">
                    <div className="mb-1 flex items-center justify-between text-[11px] text-ink-5">
                      <span className="font-semibold text-ink-3">第 {turn} 轮 · {me}</span>
                      <span className="font-mono">{formatTime(message.timestamp)}</span>
                    </div>
                    <p className="line-clamp-4 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink-2">{message.text}</p>
                  </li>
                ))}
              </ol>
            )}

            {!showAll && summary.lastClientMessage && (
              <div className="mt-3.5">
                <div className="mb-1.5 text-[11px] font-semibold tracking-[0.08em] text-ink-5">{other}最后一问</div>
                <blockquote
                  className="rounded-lg border-l-[3px] bg-ochre-soft px-3.5 py-2.5 text-[13px] leading-relaxed text-ink-2"
                  style={{ borderLeftColor: "var(--fs-accent)" }}
                  data-testid="review-last-client"
                >
                  <p className="line-clamp-5 whitespace-pre-wrap break-words">{summary.lastClientMessage.text}</p>
                </blockquote>
              </div>
            )}

            {summary.clientWaiting && (
              <div className="mt-3 flex flex-col gap-2 rounded-lg bg-warn-soft px-3.5 py-2.5 text-[12.5px] text-warn sm:flex-row sm:items-center sm:justify-between">
                <span className="flex items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  {other}最后这句你还没回复。可以先去回复，再回来交卷。
                </span>
                <button
                  type="button"
                  onClick={onReply}
                  className="inline-flex shrink-0 items-center justify-center gap-1 rounded-md border border-warn/30 bg-surface px-3 py-1.5 text-[12px] font-semibold text-ink"
                >
                  <CornerDownLeft className="size-3.5" aria-hidden="true" />
                  去回复
                </button>
              </div>
            )}
          </section>

          {/* 当前配置 / 作答卡 */}
          {card ? (
            <section className="rounded-xl border border-line bg-surface px-4 py-4 shadow-fs md:px-5" data-testid="review-card">
              <SectionTitle right={<AdjustButton onClick={onAdjust} label="调整卡片" />}>当前卡片</SectionTitle>
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <span className="rounded-md bg-brand-soft px-2 py-0.5 font-semibold text-brand">{card.answer.items.length} 项消费</span>
                <span className="rounded-md bg-paper-alt px-2 py-0.5 text-ink-3">{CARD_STATUS_LABELS[card.answer.status]}</span>
                <span className="text-ink-4">
                  已发给{card.clientName} {card.answer.sends.length}/{card.maxSends} 次
                </span>
              </div>
              {card.answer.items.length > 0 && (
                <ul className="mt-3 divide-y divide-line-2 rounded-lg border border-line-2">
                  {card.answer.items.map((it, i) => (
                    <li key={i} className="flex items-center justify-between gap-3 px-3 py-2 text-[12.5px]">
                      <span className="min-w-0 truncate text-ink-2">
                        <span className="mr-1.5 font-mono text-ink-5">{String(i + 1).padStart(2, "0")}</span>
                        {it.category.trim() || "（还没写类别）"}
                      </span>
                      <span className="shrink-0 font-mono text-ink-3">
                        {it.original || "—"} → {it.adjusted || "—"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {card.issue && (
                <p className="mt-3 flex items-start gap-1.5 rounded-lg bg-danger-soft px-3 py-2 text-[12.5px] text-danger">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  交卷前请先改卡片：{card.issue}
                </p>
              )}
            </section>
          ) : allocations.length > 0 ? (
            <section className="rounded-xl border border-line bg-surface px-4 py-4 shadow-fs md:px-5" data-testid="review-allocation">
              <SectionTitle right={<AdjustButton onClick={onAdjust} label="调整配置" />}>当前配置</SectionTitle>
              <div className="space-y-3">
                {allocations.map((section, si) => {
                  const total = totals[si];
                  return (
                    <div key={`${section.label}-${si}`}>
                      <div className="mb-1.5 flex items-center justify-between text-[12px]">
                        <span className="font-medium text-ink-3">{section.label}</span>
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold ${
                            total.balanced ? "bg-success-soft text-success-deep" : "bg-warn-soft text-warn"
                          }`}
                        >
                          合计 {total.total}%
                        </span>
                      </div>
                      <ul className="grid gap-x-4 gap-y-1.5 sm:grid-cols-2">
                        {section.items.map((it, ii) => (
                          <li key={`${it.label}-${ii}`} className="text-[12.5px]">
                            <div className="flex items-center justify-between">
                              <span className="truncate text-ink-2">{it.label}</span>
                              <span className="ml-2 shrink-0 font-mono font-semibold text-ink">{it.value}%</span>
                            </div>
                            <div className="mt-1 h-1 overflow-hidden rounded-sm bg-line-2">
                              <div className="h-full rounded-sm bg-brand" style={{ width: `${Math.min(100, Math.max(0, it.value))}%` }} />
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
              <p className="mt-3 text-[12px] text-ink-4">
                {sentAllocations.length === 0
                  ? `还没把配置发给${other}（可发 ${maxAllocationSends} 次），交卷时按上面这版提交。`
                  : `已向${other}提交 ${sentAllocations.length}/${maxAllocationSends} 次配置，最近一次在第 ${lastSent.turn} 轮${
                      matchesLastSent === false ? "；之后又改过，这版还没发给" + other + "看" : ""
                    }。`}
              </p>
            </section>
          ) : null}
        </div>
      </main>

      {/* 底部：返回修改 / 确认交卷 */}
      <footer className="shrink-0 border-t border-line bg-surface px-4 py-3 md:px-6" style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}>
        <div className="mx-auto w-full max-w-[760px]">
          {submitError && (
            <p role="alert" className="mb-2.5 flex items-start gap-1.5 rounded-lg bg-danger-soft px-3 py-2 text-[12.5px] text-danger">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>交卷没有成功：{submitError}。草稿还在，可以再试一次。</span>
            </p>
          )}
          {blockedByAttempts && !isPreview && (
            <p className="mb-2.5 text-[12.5px] text-danger">{attempts?.label}，草稿仍保留在本机。</p>
          )}
          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={onBack}
              disabled={submitting}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-line bg-surface px-4 py-2.5 text-[13.5px] font-semibold text-ink-2 transition hover:bg-paper-alt disabled:opacity-50 sm:flex-none sm:px-6"
            >
              <MessageSquare className="size-4" aria-hidden="true" />
              返回修改
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={!canConfirm}
              aria-busy={submitting}
              className="inline-flex flex-[1.4] items-center justify-center gap-1.5 rounded-lg bg-brand px-4 py-2.5 text-[13.5px] font-semibold text-brand-fg transition hover:bg-brand-lift disabled:cursor-not-allowed disabled:opacity-50 sm:ml-auto sm:flex-none sm:px-8"
            >
              {submitting ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Check className="size-4" aria-hidden="true" />}
              {submitting ? (isPreview ? "评估中…" : "正在交卷…") : "确认交卷"}
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}

function AdjustButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-brand hover:bg-brand-soft"
    >
      <SlidersHorizontal className="size-3.5" aria-hidden="true" />
      {label}
    </button>
  );
}

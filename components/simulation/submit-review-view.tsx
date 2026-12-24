"use client";

// 学生模拟对话「交卷预览」（SIM-C 方案 C）：点交卷先到这里看一遍，确认后才正式提交一次。
// 这里只读草稿：返回修改、去回复、调整配置都回到对话页，内容不丢、不消耗提交次数。
// 手机一屏放得下常见长度的对话（4 轮 9 条）：客户最后一问、配置数值和调整入口；更长的内容在中间滚动，不被底栏挡住。

import { useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ChevronRight,
  ChevronUp,
  Loader2,
  MessageCircle,
  MessagesSquare,
  Pencil,
  PieChart,
  RefreshCw,
  Send,
  WalletCards,
} from "lucide-react";
import { RunnerTopbar } from "@/components/runner/runner-topbar";
import {
  allocationMatchesLastSent,
  allocationTotals,
  buildSubmitReview,
  type AttemptStatus,
  type ReviewCheck,
  type ReviewMessage,
} from "@/lib/simulation/submit-review";
import { CARD_STATUS_LABELS, type SpendingCardAnswer } from "@/lib/student-card/spending";

interface AllocationSection {
  label: string;
  items: Array<{ label: string; value: number }>;
}

/** 服务器收下的是之前那一版（或核对不了是哪一版）：那一份算数，现在的内容留在草稿里 */
export interface AcceptedEarlier {
  submittedAt: string;
  /** 那一版有几条消息（不知道就是 null） */
  messageCount: number | null;
  /** 核对不了服务器收下的是不是现在这一版 */
  unverified?: boolean;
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
  /** 对服务器的核对（老师预览为 null） */
  check: ReviewCheck | null;
  attempts: AttemptStatus | null;
  /** 服务器收到的是之前那一版（之后又改过） */
  acceptedEarlier: AcceptedEarlier | null;
  /** 对方的回复还在路上：这时交上去的会和看到的不一致 */
  busy: boolean;
  submitting: boolean;
  submitError: string | null;
  /** 顶栏右侧「更多」 */
  menu?: ReactNode;
  onBack: () => void;
  onReply: () => void;
  onAdjust: () => void;
  onConfirm: () => void;
  onRecheck: () => void;
}

// 配置分段条的颜色：深靛、蓝、浅靛、赭石，再往后轮换语义色
const SEGMENT_COLORS = [
  "var(--fs-primary)",
  "var(--fs-info)",
  "var(--fs-primary-soft-2)",
  "var(--fs-accent)",
  "var(--fs-success)",
  "var(--fs-sim)",
  "var(--fs-ink-5)",
];

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function attemptsText(check: ReviewCheck | null, attempts: AttemptStatus | null): string | null {
  if (!check) return null;
  switch (check.state) {
    case "checking":
      return "正在读取提交次数…";
    case "recovering":
      return "这一版已经交上去了，正在找回回执…";
    case "accepted":
      return "这一版已经交上去了，再点只会找回原回执，不多算次数";
    case "in_flight":
      return "上一次交卷还在确认中";
    case "unavailable":
      return "提交次数暂时读不到，交卷时以系统为准";
    case "elsewhere":
      return "这一版在另一个打开的页面里交，这里不会再算一次";
    case "ready":
      return attempts?.label ?? null;
  }
}

function CardHeader({ icon, title, right }: { icon: ReactNode; title: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-2.5 flex min-h-7 items-center justify-between gap-2">
      <h2 className="flex min-w-0 items-center gap-1.5 text-[14px] font-semibold text-ink">
        <span className="shrink-0 text-ink-3">{icon}</span>
        <span className="truncate">{title}</span>
      </h2>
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
  check,
  attempts,
  acceptedEarlier,
  busy,
  submitting,
  submitError,
  menu,
  onBack,
  onReply,
  onAdjust,
  onConfirm,
  onRecheck,
}: SubmitReviewViewProps) {
  const [showAll, setShowAll] = useState(false);
  const summary = buildSubmitReview(messages);
  const other = interviewer ? "访谈者" : "客户";
  const me = interviewer ? "你" : "你（理财顾问）";
  const state = check?.state ?? null;
  const recoverOnly = state === "accepted";
  const recovering = state === "recovering";
  const blockedByCheck = state === "checking" || state === "recovering" || state === "in_flight" || state === "elsewhere";
  const blockedByCard = !!card?.issue;
  const blockedByAttempts = attempts?.exhausted === true;
  const canConfirm =
    summary.turns > 0 && !submitting && !busy && !blockedByCheck && (recoverOnly || (!blockedByCard && !blockedByAttempts));
  const totals = allocationTotals(allocations);
  const lastSent = sentAllocations[sentAllocations.length - 1];
  const matchesLastSent = allocationMatchesLastSent(allocations, lastSent?.allocations);
  const realMessages = messages.filter((m) => m.text.trim().length > 0);
  const latest = check?.state === "ready" ? check.latest : null;
  const attemptsLine = attemptsText(check, attempts);
  const submitsWhat = card ? "对话和卡片" : allocations.length > 0 ? "对话和配置" : "对话";

  let confirmLabel = "确认交卷";
  if (submitting) confirmLabel = isPreview ? "评估中…" : recoverOnly ? "正在找回…" : "正在交卷…";
  else if (recovering) confirmLabel = "正在找回…";
  else if (recoverOnly) confirmLabel = "找回交卷结果";

  const sentNote =
    sentAllocations.length === 0
      ? `尚未将配置发给${other}`
      : matchesLastSent === false
        ? `改过后还没发给${other}（已发 ${sentAllocations.length}/${maxAllocationSends} 次）`
        : `已发给${other} ${sentAllocations.length}/${maxAllocationSends} 次`;

  return (
    <div className="flex h-dvh flex-col" style={{ background: "var(--fs-bg)" }}>
      <RunnerTopbar
        onBack={onBack}
        backLabel="返回修改"
        backDisabled={submitting}
        title="交卷预览"
        subtitle={isPreview ? "预览模式 · 确认后只生成评估，不会产生提交" : "确认前可随时返回修改，不消耗提交次数"}
        menu={menu}
      />

      <main className="min-h-0 flex-1 overflow-y-auto" data-testid="review-main">
        <div className="mx-auto w-full max-w-[720px] space-y-3 px-4 pb-4 pt-4 md:space-y-4 md:px-6 md:pb-8 md:pt-8">
          {/* 任务名 + 轮次和消息数 + 提交次数 */}
          <header className="px-0.5">
            <h1 className="text-[19px] font-bold leading-snug tracking-tight text-ink md:text-[22px]">{taskName}</h1>
            <p className="mt-1 text-[12.5px] text-ink-4">
              模拟对话
              <span className="mx-1.5">·</span>
              <span data-testid="review-turns">
                <span className="font-mono font-semibold text-ink-2">{summary.turns}</span> 轮对话
              </span>
              <span className="mx-1.5">·</span>
              <span data-testid="review-messages">
                <span className="font-mono font-semibold text-ink-2">{summary.messageCount}</span> 条消息
              </span>
            </p>
            {attemptsLine && (
              <p className="mt-0.5 text-[12px] text-ink-4" data-testid="review-attempts">
                {attemptsLine}
              </p>
            )}
          </header>

          {acceptedEarlier && (
            <section
              role="status"
              data-testid="review-accepted-earlier"
              className="rounded-xl border border-line bg-brand-soft px-3.5 py-2.5 text-[12.5px] leading-relaxed text-ink-2"
            >
              {acceptedEarlier.unverified
                ? `服务器 ${formatTime(acceptedEarlier.submittedAt)} 收下了你的一份提交，算 1 次，但暂时核对不了收下的是不是现在这一版，所以现在的内容先留在草稿里。`
                : `你 ${formatTime(acceptedEarlier.submittedAt)} 交的那一版${acceptedEarlier.messageCount != null ? `（${acceptedEarlier.messageCount} 条消息）` : ""}已经交上去了，算 1 次。之后改的内容还在草稿里，没有交。`}
              {acceptedEarlier.unverified
                ? blockedByAttempts
                  ? "点「重新核对」会再核对一次，不会多算次数。"
                  : "点「重新核对」或「确认交卷」都会先核对收下的是哪一版，沿用原来的提交编号，不会多算次数。"
                : blockedByAttempts
                  ? "提交次数已用完，老师收到的是那一版。"
                  : state === "elsewhere"
                    ? ""
                    : "要交现在这版，确认后算新的一次。"}
              {acceptedEarlier.unverified && (
                <button
                  type="button"
                  onClick={onRecheck}
                  disabled={submitting || blockedByCheck}
                  className="mt-2 flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-[12px] font-semibold text-ink disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RefreshCw className={`size-3.5 ${blockedByCheck ? "animate-spin" : ""}`} aria-hidden="true" />
                  重新核对
                </button>
              )}
            </section>
          )}

          {/* 最近两次回答 + 客户最后的问题 */}
          <section className="rounded-xl border border-line bg-surface px-4 py-3.5 shadow-fs md:px-5">
            <CardHeader
              icon={<MessagesSquare className="size-4" aria-hidden="true" />}
              title={showAll ? "完整对话" : "最近两次回答"}
              right={
                <button
                  type="button"
                  onClick={() => setShowAll((v) => !v)}
                  aria-expanded={showAll}
                  className="-mr-1.5 inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-1 text-[12.5px] font-semibold text-ink-2 hover:bg-paper-alt"
                >
                  {showAll ? "收起" : `全部对话（${summary.messageCount} 条）`}
                  {showAll ? <ChevronUp className="size-3.5" aria-hidden="true" /> : <ChevronRight className="size-3.5" aria-hidden="true" />}
                </button>
              }
            />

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
                  <li key={message.id} className="grid grid-cols-[2.75rem_1fr] gap-2">
                    <span className="pt-px font-mono text-[12px] text-ink-4" title={`第 ${turn} 轮`}>
                      {formatTime(message.timestamp)}
                    </span>
                    <p className="line-clamp-3 min-w-0 whitespace-pre-wrap break-words border-l-2 border-line pl-3 text-[13.5px] leading-[1.6] text-ink-2">
                      {message.text}
                    </p>
                  </li>
                ))}
              </ol>
            )}

            {!showAll && summary.lastClientMessage && (
              <div
                className="mt-3 rounded-lg border px-3.5 py-2.5"
                style={{ background: "var(--fs-accent-soft)", borderColor: "color-mix(in srgb, var(--fs-accent) 35%, transparent)" }}
              >
                <div className="flex min-h-6 items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: "var(--fs-warn)" }}>
                    <MessageCircle className="size-3.5" aria-hidden="true" />
                    {other}最后的问题
                  </span>
                  {summary.clientWaiting && (
                    <button
                      type="button"
                      onClick={onReply}
                      disabled={submitting}
                      data-testid="review-unanswered"
                      aria-label={`还没回复，去回复${other}`}
                      className="-mr-1.5 inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[12.5px] font-semibold text-ink-2 hover:bg-surface/60 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      去回复
                      <ChevronRight className="size-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
                <p
                  className="mt-1 line-clamp-3 whitespace-pre-wrap break-words text-[13.5px] leading-[1.6] text-ink-2"
                  data-testid="review-last-client"
                >
                  {summary.lastClientMessage.text}
                </p>
              </div>
            )}
          </section>

          {/* 当前配置 / 作答卡 */}
          {card ? (
            <section className="rounded-xl border border-line bg-surface px-4 py-3.5 shadow-fs md:px-5" data-testid="review-card">
              <CardHeader
                icon={<WalletCards className="size-4" aria-hidden="true" />}
                title="当前卡片"
                right={<AdjustButton onClick={onAdjust} label="调整卡片" disabled={submitting} />}
              />
              <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                <span className="rounded-md bg-brand-soft px-2 py-0.5 font-semibold text-brand">{card.answer.items.length} 项消费</span>
                <span className="rounded-md bg-paper-alt px-2 py-0.5 text-ink-3">{CARD_STATUS_LABELS[card.answer.status]}</span>
                <span className="text-ink-4">
                  已发给{card.clientName} {card.answer.sends.length}/{card.maxSends} 次
                </span>
              </div>
              {card.answer.items.length > 0 && (
                <ul className="mt-2 divide-y divide-line-2 rounded-lg border border-line-2">
                  {card.answer.items.map((it, i) => (
                    <li key={i} className="flex items-center justify-between gap-3 px-3 py-1.5 text-[12.5px]">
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
                <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-danger-soft px-3 py-2 text-[12.5px] text-danger">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  交卷前请先改卡片：{card.issue}
                </p>
              )}
            </section>
          ) : allocations.length > 0 ? (
            <section className="rounded-xl border border-line bg-surface px-4 py-3.5 shadow-fs md:px-5" data-testid="review-allocation">
              <CardHeader
                icon={<PieChart className="size-4" aria-hidden="true" />}
                title={allocations.length === 1 ? allocations[0].label : "当前配置"}
                right={<AdjustButton onClick={onAdjust} label="调整配置" disabled={submitting} />}
              />
              <div className="space-y-3">
                {allocations.map((section, si) => {
                  const total = totals[si];
                  return (
                    <div key={`${section.label}-${si}`}>
                      {allocations.length > 1 && (
                        <div className="mb-1.5 text-[12px] font-medium text-ink-3">{section.label}</div>
                      )}
                      <div className="flex h-2 overflow-hidden rounded-full bg-line-2" aria-hidden="true">
                        {section.items.map((it, ii) => (
                          <div
                            key={`${it.label}-${ii}`}
                            className="h-full"
                            style={{
                              width: `${Math.min(100, Math.max(0, it.value))}%`,
                              background: SEGMENT_COLORS[ii % SEGMENT_COLORS.length],
                              marginRight: it.value > 0 && ii < section.items.length - 1 ? 2 : 0,
                            }}
                          />
                        ))}
                      </div>
                      <ul className="mt-2.5 grid grid-cols-2 gap-x-6 gap-y-1.5" aria-label={`${section.label}的配置`}>
                        {section.items.map((it, ii) => (
                          <li key={`${it.label}-${ii}`} className="flex min-w-0 items-center gap-1.5 text-[12.5px]">
                            <span
                              className="size-2 shrink-0 rounded-sm"
                              style={{ background: SEGMENT_COLORS[ii % SEGMENT_COLORS.length] }}
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1 truncate text-ink-2">{it.label}</span>
                            <b className="shrink-0 font-mono font-semibold text-ink">{it.value}%</b>
                          </li>
                        ))}
                      </ul>
                      <div className="mt-2.5 flex items-center justify-between gap-3 border-t border-line-2 pt-2 text-[12px]">
                        <span className="text-ink-4">
                          合计{" "}
                          <b className={`font-mono font-semibold ${total.balanced ? "text-ink" : "text-warn"}`}>{total.total}%</b>
                          {!total.balanced && <span className="ml-1 text-warn">（不是 100%）</span>}
                        </span>
                        {si === allocations.length - 1 && <span className="min-w-0 truncate text-right text-ink-4">{sentNote}</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}
        </div>
      </main>

      {/* 底部：返回修改 / 确认交卷 */}
      <footer
        className="shrink-0 border-t border-line bg-surface px-4 pt-2.5 md:px-0 md:pt-3"
        style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
        data-testid="review-footer"
      >
        {/* 与上方卡片同宽（main 内容区 max-w-720 再减左右 px-6） */}
        <div className="mx-auto w-full max-w-[720px] md:px-6">
          {submitError && (
            <p role="alert" className="mb-2 flex items-start gap-1.5 rounded-lg bg-danger-soft px-3 py-2 text-[12.5px] text-danger">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span>
                交卷没有成功：{submitError}。草稿还在{isPreview ? "，可以再试一次" : "；再点一次不会多算次数，已经交上去的只会找回原回执"}。
              </span>
            </p>
          )}
          {busy && (
            <p role="status" data-testid="review-busy" className="mb-2 flex items-center justify-center gap-1.5 text-[12.5px] text-warn">
              <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
              {other}还在回复，等回复完成再交卷。
            </p>
          )}
          {state === "in_flight" && (
            <p
              role="status"
              data-testid="review-in-flight"
              className="mb-2 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[12.5px] text-warn"
            >
              <span>上一次交卷还在确认中，稍等几秒再核对，免得算两次。</span>
              <button
                type="button"
                onClick={onRecheck}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-[12px] font-semibold text-ink"
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                重新核对
              </button>
            </p>
          )}
          {state === "elsewhere" && (
            <p
              role="status"
              data-testid="review-elsewhere"
              className="mb-2 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-[12.5px] text-warn"
            >
              <span>这一版已在你另一个打开的页面里交了，回执在那边；为免多算，这里不再交。那边交完或关掉后点「重新核对」。</span>
              <button
                type="button"
                onClick={onRecheck}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-[12px] font-semibold text-ink"
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                重新核对
              </button>
            </p>
          )}
          {blockedByAttempts && !isPreview && !recoverOnly && (
            <p className="mb-2 text-center text-[12.5px] text-danger" data-testid="review-exhausted">
              {attempts?.label}，草稿仍保留在本机
              {latest
                ? `；老师收到的是 ${formatTime(latest.submittedAt)} 交的那一版${latest.messageCount !== null ? `（${latest.messageCount} 条消息）` : ""}`
                : ""}
              。
            </p>
          )}
          <p className="mb-2.5 text-center text-[12px] leading-snug text-ink-4" data-testid="review-release-note">
            {isPreview ? "预览模式：确认后只生成评估，不会产生提交。" : `将提交${submitsWhat}，成绩在教师公布后可见。`}
          </p>
          <div className="flex gap-2.5">
            <button
              type="button"
              onClick={onBack}
              disabled={submitting}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-line bg-surface px-4 py-3 text-[14px] font-semibold text-ink-2 transition hover:bg-paper-alt disabled:opacity-50 md:flex-none md:px-8"
            >
              返回修改
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={!canConfirm}
              aria-busy={submitting || recovering}
              className="inline-flex flex-[1.4] items-center justify-center gap-1.5 rounded-xl bg-brand px-4 py-3 text-[14px] font-semibold text-brand-fg transition hover:bg-brand-lift disabled:cursor-not-allowed disabled:opacity-50 md:ml-auto md:flex-none md:px-10"
            >
              {submitting || recovering ? (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="size-4" aria-hidden="true" />
              )}
              {confirmLabel}
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}

function AdjustButton({ onClick, label, disabled }: { onClick: () => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="-mr-1.5 inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-[12.5px] font-semibold text-ink-2 hover:bg-paper-alt disabled:cursor-not-allowed disabled:opacity-50"
    >
      <Pencil className="size-3.5" aria-hidden="true" />
      {label}
    </button>
  );
}

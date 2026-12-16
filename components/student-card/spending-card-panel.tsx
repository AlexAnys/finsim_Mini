"use client";

import { Loader2, Plus, Send, Trash2 } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { CardStatusChip } from "./spending-card-review";
import {
  emptySpendingItem,
  formatMoney,
  spendingLimits,
  spendingRangeIssue,
  SPENDING_QUOTE_MAX,
  type QuoteMark,
  type SpendingCardAnswer,
  type SpendingCardConfig,
  type SpendingCardItemAnswer,
} from "@/lib/student-card/spending";

export const MAX_CARD_SENDS = 5;

/**
 * 学生作答时的消费优化卡（模拟对话页右栏）。
 * 只让学生填和发给客户，不显示算得对不对：核对结果是给老师看的。
 */
export function SpendingCardPanel({
  config,
  answer,
  quoteMarks,
  disabled,
  sending,
  onEdit,
  onSend,
  className,
}: {
  config: SpendingCardConfig;
  answer: SpendingCardAnswer;
  /** 每项的客户原话来源（第几句 / 自己写的） */
  quoteMarks: QuoteMark[];
  disabled: boolean;
  sending: boolean;
  onEdit: (update: (prev: SpendingCardAnswer) => SpendingCardAnswer) => void;
  onSend: () => void;
  className?: string;
}) {
  const clientName = config.clientName || "客户";
  const { min, max, label } = spendingLimits(config);
  const issue = spendingRangeIssue(config, answer);
  const sendsLeft = MAX_CARD_SENDS - answer.sends.length;

  const setItem = (i: number, patch: Partial<SpendingCardItemAnswer>) =>
    onEdit((prev) => ({ ...prev, items: prev.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) }));
  const addItem = () =>
    onEdit((prev) => (prev.items.length >= max ? prev : { ...prev, items: [...prev.items, emptySpendingItem()] }));
  const removeItem = (i: number) =>
    onEdit((prev) => (prev.items.length <= min ? prev : { ...prev, items: prev.items.filter((_, j) => j !== i) }));
  const setSum = (key: keyof SpendingCardAnswer["summary"], value: string) =>
    onEdit((prev) => ({ ...prev, summary: { ...prev.summary, [key]: value } }));

  const inputCls =
    "h-9 rounded-md border border-line bg-surface px-2 text-[13px] text-ink outline-none focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-60";

  return (
    <aside
      aria-label="消费优化卡"
      className={`w-full shrink-0 flex-col md:w-[400px] lg:w-[440px] ${className ?? "flex"}`}
      style={{ background: "var(--fs-surface)", borderLeft: "1px solid var(--fs-line)" }}
    >
      {/* 状态放在标题旁边：右上角会被页面的「反馈」悬浮按钮挡住 */}
      <div className="px-[18px] py-3.5" style={{ borderBottom: "2px solid var(--fs-primary)" }}>
        <div className="flex items-center gap-2.5">
          <span className="text-[16px] font-bold" style={{ color: "var(--fs-primary)" }}>
            消费优化卡
          </span>
          <CardStatusChip status={answer.status} />
        </div>
        <p className="m-0 mt-0.5 text-[11.5px]" style={{ color: "var(--fs-ink-4)" }}>
          客户：{clientName} · 边聊边填，填完发给{clientName}确认
        </p>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto px-[18px] pb-20 pt-3.5">
        <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-md px-3 py-2 text-[12px]" style={{ background: "var(--fs-bg-alt)", color: "var(--fs-ink-3)" }}>
          <span>月收入 {formatMoney(config.monthlyIncome)} 元</span>
          <span>原月支出 {formatMoney(config.monthlyExpense)} 元</span>
          <span>原月结余 {formatMoney(config.monthlyIncome - config.monthlyExpense)} 元</span>
          <span>目标月结余 {formatMoney(config.targetSurplus)} 元</span>
        </div>
        <p className="m-0 text-[12px]" style={{ color: "var(--fs-ink-4)" }}>
          要优化哪些消费，根据对话自己选 {label} 项；可以加项、删项。空行、没动过的预填行和金额不变的项目不计入核算。
        </p>

        {answer.items.map((it, i) => {
          const no = String(i + 1).padStart(2, "0");
          const mark = quoteMarks[i];
          const source =
            mark?.status === "linked" ? `引自第 ${mark.messageIndex} 句` : mark?.status === "found" ? `在第 ${mark.messageIndex} 句找到` : mark?.status === "not_found" ? "自己写的" : "";
          return (
            <div key={i} className="overflow-hidden rounded-lg border" style={{ borderColor: "var(--fs-line)" }}>
              <div className="space-y-2 px-3 py-2.5" style={{ background: "var(--fs-primary-soft)" }}>
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-bold" style={{ color: "var(--fs-primary)" }}>
                    {no}
                  </span>
                  <input
                    aria-label={`第 ${no} 项要优化的消费`}
                    value={it.category}
                    maxLength={40}
                    disabled={disabled}
                    placeholder="要优化的消费，例如：服饰鞋包"
                    onChange={(e) => setItem(i, { category: e.target.value })}
                    className={`${inputCls} min-w-0 flex-1 font-semibold`}
                  />
                  <button
                    type="button"
                    aria-label={`删掉第 ${no} 项`}
                    title={answer.items.length <= min ? `至少留 ${min} 项` : `删掉第 ${no} 项`}
                    disabled={disabled || answer.items.length <= min}
                    onClick={() => removeItem(i)}
                    className="inline-flex size-8 shrink-0 items-center justify-center rounded-md disabled:opacity-40"
                    style={{ color: "var(--fs-ink-4)" }}
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                  </button>
                </div>
                <span className="flex flex-wrap items-center gap-1 pl-6 text-[12.5px]" style={{ color: "var(--fs-primary)" }}>
                  <span>每月</span>
                  <input aria-label={`第 ${no} 项原来每月金额`} inputMode="decimal" maxLength={20} disabled={disabled} value={it.original} placeholder="原金额" onChange={(e) => setItem(i, { original: e.target.value })} className={`${inputCls} w-[72px] text-right tabular-nums`} />
                  <span aria-hidden="true">→</span>
                  <input aria-label={`第 ${no} 项调整后每月金额`} inputMode="decimal" maxLength={20} disabled={disabled} value={it.adjusted} placeholder="调整后" onChange={(e) => setItem(i, { adjusted: e.target.value })} className={`${inputCls} w-[72px] text-right tabular-nums`} />
                  <span>元，省</span>
                  <input aria-label={`第 ${no} 项每月省多少`} inputMode="decimal" maxLength={20} disabled={disabled} value={it.saved} placeholder="__" onChange={(e) => setItem(i, { saved: e.target.value })} className={`${inputCls} w-[64px] text-right tabular-nums`} />
                  <span>元</span>
                </span>
              </div>
              <div className="space-y-2.5 px-3 py-2.5" style={{ background: "var(--fs-bg)" }}>
                <label className="block space-y-1">
                  <span className="flex justify-between gap-2 text-[12px] font-semibold" style={{ color: "var(--fs-ink-3)" }}>
                    <span>
                      客户原话
                      <span className="ml-1 font-normal" style={{ color: "var(--fs-ink-4)" }}>（可引用，也可自己写）</span>
                    </span>
                    <span className="font-normal" style={{ color: "var(--fs-ink-4)" }}>{source}</span>
                  </span>
                  <Textarea
                    aria-label={`第 ${no} 项的客户原话`}
                    rows={2}
                    maxLength={SPENDING_QUOTE_MAX}
                    disabled={disabled}
                    value={it.quote}
                    placeholder={`点左边${clientName}说的话下面的「引用到卡片」，或者自己写${clientName}的想法`}
                    onChange={(e) => setItem(i, { quote: e.target.value, quoteMessageId: undefined })}
                    className="min-h-0 text-[13px]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[12px] font-semibold" style={{ color: "var(--fs-ink-3)" }}>动机与需要</span>
                  <Textarea aria-label={`第 ${no} 项的动机与需要`} rows={2} maxLength={1000} disabled={disabled} value={it.motive} placeholder="客户为什么花这笔钱，背后真正的需要是什么" onChange={(e) => setItem(i, { motive: e.target.value })} className="min-h-0 text-[13px]" />
                </label>
                <label className="block space-y-1">
                  <span className="text-[12px] font-semibold" style={{ color: "var(--fs-ink-3)" }}>调整做法</span>
                  <Textarea aria-label={`第 ${no} 项的调整做法`} rows={2} maxLength={1000} disabled={disabled} value={it.method} placeholder="具体怎么调，客户能接受的做法" onChange={(e) => setItem(i, { method: e.target.value })} className="min-h-0 text-[13px]" />
                </label>
              </div>
            </div>
          );
        })}

        <button
          type="button"
          onClick={addItem}
          disabled={disabled || answer.items.length >= max}
          className="flex h-10 w-full items-center justify-center gap-1.5 rounded-lg border border-dashed text-[13px] font-semibold disabled:opacity-50"
          style={{ borderColor: "var(--fs-primary)", color: "var(--fs-primary)" }}
        >
          <Plus className="size-4" aria-hidden="true" />
          {answer.items.length >= max ? `最多 ${max} 项` : "再加一项要优化的消费"}
        </button>

        <div className="grid grid-cols-2 gap-3 rounded-lg p-3" style={{ background: "var(--fs-success-soft)" }}>
          {(
            [
              ["saved", "每月节省", "元"],
              ["surplus", "月结余", "元"],
              ["rate", "结余率", "%"],
              ["gap", "目标缺口", "元"],
            ] as const
          ).map(([key, label, unit]) => (
            <label key={key} className="min-w-0 space-y-1">
              <span className="block text-[12px]" style={{ color: "var(--fs-success-deep)" }}>{label}</span>
              <span className="flex items-center gap-1">
                <input aria-label={label} inputMode="decimal" maxLength={20} disabled={disabled} value={answer.summary[key]} placeholder="____" onChange={(e) => setSum(key, e.target.value)} className={`${inputCls} w-full min-w-0 text-[15px] font-semibold tabular-nums`} />
                <span className="text-[13px]" style={{ color: "var(--fs-success-deep)" }}>{unit}</span>
              </span>
            </label>
          ))}
        </div>

        <div className="space-y-1">
          <div className="text-[13px] font-semibold" style={{ color: "var(--fs-primary)" }}>客户意见</div>
          <p className="m-0 whitespace-pre-wrap rounded-md px-3 py-2 text-[12.5px] leading-relaxed" style={{ background: "var(--fs-bg-alt)", color: answer.clientOpinion ? "var(--fs-ink-2)" : "var(--fs-ink-4)" }}>
            {answer.clientOpinion || `还没发给${clientName}。发出后，${clientName}在对话里的表态会记在这里。`}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2.5 px-[18px] py-3" style={{ borderTop: "1px solid var(--fs-line-2)" }}>
        {issue && (
          <p role="status" className="m-0 w-full text-[12px]" style={{ color: "var(--fs-warn)" }}>
            {issue}
          </p>
        )}
        <button
          type="button"
          onClick={onSend}
          disabled={disabled || sending || !!issue || sendsLeft <= 0}
          className="inline-flex h-10 items-center gap-1.5 rounded-lg px-4 text-[13px] font-semibold text-white disabled:opacity-50"
          style={{ background: "var(--fs-primary)" }}
        >
          {sending ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Send className="size-4" aria-hidden="true" />}
          发给{clientName}确认
        </button>
        <span className="text-[11.5px]" style={{ color: "var(--fs-ink-4)" }}>
          {sendsLeft > 0 ? `${clientName}会在对话里表态，还可以发 ${sendsLeft} 次` : "发送次数已用完，可以直接结束对话"}
        </span>
      </div>
    </aside>
  );
}

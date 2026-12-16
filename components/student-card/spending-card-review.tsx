"use client";

import { Check, X } from "lucide-react";
import {
  CARD_STATUS_LABELS,
  formatMoney,
  formatRate,
  type CardStatus,
  type NumberMark,
  type QuoteMark,
  type SpendingCardAnswer,
  type SpendingCardCheck,
  type SpendingCardConfig,
} from "@/lib/student-card/spending";

/**
 * 老师看到的消费优化卡：学生填的内容 + 系统核对结果（算错的标出来；客户原话标来源，自己写的不算错）。
 * 批改抽屉和老师预览结束页共用。
 */

export function CardStatusChip({ status }: { status: CardStatus }) {
  const tone: Record<CardStatus, string> = {
    draft: "bg-paper-alt text-ink-4",
    pending: "bg-warn-soft text-warn",
    confirmed: "bg-success-soft text-success-deep",
    objection: "bg-danger-soft text-danger",
  };
  return (
    <span className={`shrink-0 rounded-md px-2.5 py-1 text-[12px] font-semibold ${tone[status]}`}>
      {CARD_STATUS_LABELS[status]}
    </span>
  );
}

function NumberMarkLine({ mark, rate = false }: { mark: NumberMark; rate?: boolean }) {
  if (mark.status === "ok") {
    return (
      <span className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-success-deep">
        <Check className="size-3" aria-hidden="true" />
        算对了
      </span>
    );
  }
  if (mark.status === "wrong") {
    const fmt = rate ? formatRate(mark.expected ?? NaN) : `${formatMoney(mark.expected ?? NaN)} 元`;
    return (
      <span className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-danger">
        <X className="size-3" aria-hidden="true" />
        应为 {fmt}
      </span>
    );
  }
  return (
    <span className="text-[11.5px] text-ink-5">
      {mark.status === "empty" ? "学生没填" : "原金额或调整后金额没填，无法核对"}
    </span>
  );
}

function QuoteMarkLine({ mark, clientName }: { mark: QuoteMark; clientName: string }) {
  if (mark.status === "linked" || mark.status === "found") {
    return (
      <span className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-success-deep">
        <Check className="size-3" aria-hidden="true" />
        {mark.status === "linked" ? `点选引用，${clientName}第 ${mark.messageIndex} 句的原话` : `在对话第 ${mark.messageIndex} 句里找到`}
      </span>
    );
  }
  // 老师 2026-12 反馈：原话可以不引用、学生自己写；只标来源，不当错误
  if (mark.status === "not_found") return <span className="text-[11.5px] text-ink-4">学生自己写的</span>;
  return null; // 没写：上面已显示「（没填）」
}

/** 没填 / 无法核对的数字格（原话、动机、做法是文字，可以自己写，不计入；不计入核算的行也不算） */
function countMarks(check: SpendingCardCheck, status: "empty" | "na"): number {
  const nums = [...check.items.filter((x) => !x.skipped).map((x) => x.saved), ...Object.values(check.summary)];
  return nums.filter((m) => m.status === status).length;
}

const SKIPPED_LABEL = { empty: "空白项", unchanged: "金额不变", preset: "未选作调整" } as const;

export function cardProblemSummary(check: SpendingCardCheck): string {
  const parts: string[] = [];
  if (check.wrongCount > 0) parts.push(`${check.wrongCount} 处计算不对`);
  const unavailable = countMarks(check, "na");
  if (unavailable > 0) parts.push(`${unavailable} 处无法核对`);
  const blank = countMarks(check, "empty");
  if (blank > 0) parts.push(`${blank} 处没填`);
  return parts.length > 0 ? parts.join(" · ") : "计算都已核对";
}

export function SpendingCardReview({
  config,
  answer,
  check,
  studentName,
}: {
  config: SpendingCardConfig;
  answer: SpendingCardAnswer;
  check: SpendingCardCheck;
  studentName?: string;
}) {
  const clientName = config.clientName || "客户";
  const problems = check.wrongCount + countMarks(check, "empty") + countMarks(check, "na");
  const sums: Array<{ key: keyof SpendingCardCheck["summary"]; label: string; unit: string }> = [
    { key: "saved", label: "每月节省", unit: "元" },
    { key: "surplus", label: "月结余", unit: "元" },
    { key: "rate", label: "结余率", unit: "%" },
    { key: "gap", label: "目标缺口", unit: "元" },
  ];
  return (
    <section aria-label="学生提交的消费优化卡" className="space-y-3 rounded-lg border border-line bg-surface p-3.5">
      <div className="flex items-start justify-between gap-3 border-b-2 border-brand pb-2.5">
        <div className="min-w-0">
          <h4 className="m-0 text-[16px] font-bold text-brand">消费优化卡</h4>
          <p className="m-0 mt-0.5 text-[11.5px] text-ink-4">
            {studentName ? `学生 ${studentName} · ` : ""}客户：{clientName} · 共 {answer.items.length} 项 ·{" "}
            <span className={problems > 0 ? "font-semibold text-danger" : "text-success-deep"}>{cardProblemSummary(check)}</span>
          </p>
          {/* 评分标准没到之前 AI 不看卡片打分（成绩相关，等老师定）；先说清楚，免得把 AI 分当成看过卡片的分 */}
          <p className="m-0 mt-0.5 text-[11.5px] text-ink-4">AI 初评分目前只看对话，没看这张卡片；卡片部分以你的判断为准。</p>
        </div>
        <CardStatusChip status={answer.status} />
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1 rounded-md bg-paper-alt px-3 py-2 text-[12px] text-ink-3">
        <span>月收入 {formatMoney(config.monthlyIncome)} 元</span>
        <span>原月支出 {formatMoney(config.monthlyExpense)} 元</span>
        <span>原月结余 {formatMoney(config.monthlyIncome - config.monthlyExpense)} 元</span>
        <span>目标月结余 {formatMoney(config.targetSurplus)} 元</span>
      </div>

      {answer.items.map((it, i) => {
        const no = String(i + 1).padStart(2, "0");
        const mark = check.items[i];
        return (
          <div key={i} className="overflow-hidden rounded-md border border-line">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-brand-soft px-3 py-2 text-brand">
              <span className="text-[13px] font-bold">
                {no}　{it.category || "（没填类别）"}
              </span>
              <span className="flex flex-wrap items-center gap-x-2 text-[12.5px]">
                <span className="tabular-nums">
                  {it.original || "____"} → {it.adjusted || "____"} 元　省 {it.saved || "__"} 元
                </span>
                {mark?.skipped ? (
                  <span className="text-xs text-ink-4">{SKIPPED_LABEL[mark.skipped]}，不计入核算</span>
                ) : mark && <NumberMarkLine mark={mark.saved} />}
              </span>
            </div>
            <dl className="m-0 grid grid-cols-[76px_minmax(0,1fr)] gap-x-3 gap-y-2 bg-paper px-3 py-2.5 text-[12.5px] leading-relaxed">
              <dt className="font-semibold text-ink-4">客户原话</dt>
              <dd className="m-0">
                <span className="whitespace-pre-wrap text-ink-2">{it.quote || "（没填）"}</span>
                {mark && (
                  <span className="block">
                    <QuoteMarkLine mark={mark.quote} clientName={clientName} />
                  </span>
                )}
              </dd>
              <dt className="font-semibold text-ink-4">动机与需要</dt>
              <dd className="m-0 whitespace-pre-wrap text-ink-2">{it.motive || "（没填）"}</dd>
              <dt className="font-semibold text-ink-4">调整做法</dt>
              <dd className="m-0 whitespace-pre-wrap text-ink-2">{it.method || "（没填）"}</dd>
            </dl>
          </div>
        );
      })}

      <div className="grid grid-cols-2 gap-3 rounded-md bg-success-soft p-3 sm:grid-cols-4">
        {sums.map((f) => (
          <div key={f.key} className="min-w-0">
            <div className="text-[11.5px] text-success-deep">{f.label}</div>
            <div className="text-[16px] font-bold tabular-nums text-success-deep">
              {answer.summary[f.key] ? `${answer.summary[f.key]}${f.unit === "%" && !/%|％/.test(answer.summary[f.key]) ? "%" : f.unit === "元" ? " 元" : ""}` : "____"}
            </div>
            <NumberMarkLine mark={check.summary[f.key]} rate={f.unit === "%"} />
          </div>
        ))}
      </div>

      <div className="space-y-1">
        <h5 className="m-0 text-[12.5px] font-semibold text-brand">客户意见</h5>
        <p className="m-0 whitespace-pre-wrap rounded-md bg-paper-alt px-3 py-2 text-[12.5px] leading-relaxed text-ink-2">
          {answer.clientOpinion || `学生没有把卡片发给${clientName}确认。`}
        </p>
        {answer.sends.length > 0 && (
          <p className="m-0 text-[11px] text-ink-5">
            共发给{clientName} {answer.sends.length} 次：
            {answer.sends.map((s, i) => `第 ${i + 1} 次${s.verdict === "confirmed" ? "同意" : s.verdict === "objection" ? "有意见" : "已回复"}`).join("，")}
          </p>
        )}
      </div>
    </section>
  );
}

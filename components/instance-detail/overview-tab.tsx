"use client";

import { useMemo } from "react";
import { Flame, Sparkles, CheckCircle2, Clock, Calendar, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  buildFunnel,
  formatCountdown,
  type OverviewStats,
} from "./overview-utils";

export type { OverviewStats } from "./overview-utils";

export interface OverviewTabProps {
  instance: {
    id: string;
    title: string;
    description: string | null;
    taskType: string;
    dueAt: string;
    publishedAt: string | null;
    createdAt: string;
  };
  stats: OverviewStats;
  /** 还没交的学生数；名单或提交列表不全时为 null（不从全班人数或提交份数推算） */
  missingCount: number | null;
  /** 提交列表没加载出来 */
  loadError?: boolean;
  onRetryLoad?: () => void;
  onRemind: () => void;
  onStartGrading: () => void;
  onPreviewStudent: () => void;
  onEditSnapshot?: () => void;
}

export function OverviewTab({
  instance,
  stats,
  missingCount,
  loadError = false,
  onRetryLoad,
  onRemind,
  onStartGrading,
  onPreviewStudent,
  onEditSnapshot,
}: OverviewTabProps) {
  const funnel = useMemo(() => buildFunnel(stats), [stats]);

  const countdown = formatCountdown(instance.dueAt);
  const unsubmitted = missingCount ?? 0;
  const { failed, review, withdrawn, running } = stats.work ?? { failed: 0, review: 0, withdrawn: 0, running: 0 };
  const toHandle = failed + review + withdrawn;
  const graded = stats.graded ?? 0;

  const publishedLabel = instance.publishedAt
    ? new Date(instance.publishedAt).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "未发布";

  const dueLabel = new Date(instance.dueAt).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <div
      id="tabpanel-overview"
      role="tabpanel"
      aria-labelledby="tab-overview"
      className="grid gap-5 md:grid-cols-[2fr_1fr]"
    >
      {/* LEFT */}
      <div className="flex flex-col gap-4">
        {/* 交付漏斗 */}
        <section className="rounded-xl border border-line bg-surface p-5">
          <h2 className="text-sm font-semibold text-ink">交付漏斗</h2>
          <div className="mt-3.5 grid grid-cols-2 gap-3 md:grid-cols-4">
            {funnel.map((f) => {
              const safePct = Math.max(0, Math.min(1, f.pct));
              return (
                <div key={f.key}>
                  <div className="text-[11px] font-medium uppercase tracking-[0.8px] text-ink-5">
                    {f.label}
                  </div>
                  <div className="mt-1 text-[26px] font-bold tabular-nums tracking-[-0.02em] text-ink md:text-[28px]">
                    {f.value ?? "—"}
                    {stats.assigned !== null && (
                      <span className="ml-1 text-sm font-medium text-ink-5">
                        /{stats.assigned}
                      </span>
                    )}
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded bg-paper-alt">
                    <div
                      className={`h-full rounded ${f.barClass}`}
                      style={{ width: `${safePct * 100}%` }}
                    />
                  </div>
                  <div className="mt-1.5 text-[11px] text-ink-4">{f.sub}</div>
                </div>
              );
            })}
          </div>
        </section>

        {/* 任务说明 */}
        <section className="rounded-xl border border-line bg-surface p-5">
          <h2 className="text-sm font-semibold text-ink">任务说明</h2>
          {instance.description ? (
            <p className="mt-2 text-xs leading-relaxed text-ink-3">
              {instance.description}
            </p>
          ) : (
            <p className="mt-2 text-xs text-ink-5">（未填写任务说明）</p>
          )}
          <Button
            variant="outline"
            size="sm"
            className="mt-3 w-full"
            onClick={onPreviewStudent}
          >
            预览学生视角
          </Button>
          {onEditSnapshot && (
            <Button
              variant="outline"
              size="sm"
              className="mt-2 w-full"
              onClick={onEditSnapshot}
              data-action="edit-snapshot"
            >
              <Pencil className="mr-1 size-3.5" />
              编辑配置
            </Button>
          )}
        </section>
      </div>

      {/* RIGHT */}
      <div className="flex flex-col gap-4">
        {/* 需要你处理 */}
        <section className="rounded-xl border border-line bg-surface p-[18px] border-l-[3px] border-l-warn">
          <div className="text-[13px] font-semibold text-ink">需要你处理</div>
          <p className="mt-0.5 mb-3 text-[11.5px] text-ink-4">
            打开页面先看这里
          </p>

          {loadError ? (
            <div role="alert" className="flex items-center justify-between gap-2 py-2.5 text-xs text-danger">
              <span>提交列表没加载出来，暂时算不出谁没交、哪些待批改。</span>
              {onRetryLoad && (
                <Button variant="outline" size="xs" onClick={onRetryLoad}>
                  重试
                </Button>
              )}
            </div>
          ) : unsubmitted === 0 && toHandle === 0 && running === 0 ? (
            <div className="py-4 text-center text-xs text-ink-5">
              暂无需要处理的事项
            </div>
          ) : (
            <ul className="divide-y divide-line-2">
              {unsubmitted > 0 && (
                <li className="flex items-center gap-2.5 py-2.5">
                  <span className="grid size-7 shrink-0 place-items-center rounded-md bg-danger-soft text-danger">
                    <Flame className="size-[13px]" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-ink-2">
                      {unsubmitted} 名学生未提交
                    </div>
                    <div className="mt-0.5 text-[11px] text-ink-5">
                      {countdown.text}
                    </div>
                  </div>
                  <Button variant="outline" size="xs" onClick={onRemind}>
                    催交
                  </Button>
                </li>
              )}
              {toHandle > 0 && (
                <li className="flex items-center gap-2.5 py-2.5">
                  <span className="grid size-7 shrink-0 place-items-center rounded-md bg-warn-soft text-warn">
                    <CheckCircle2 className="size-[13px]" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-ink-2">
                      {toHandle} 份等你批改
                    </div>
                    <div className="mt-0.5 text-[11px] text-ink-5">
                      {[failed > 0 && `AI 没批成 ${failed} 份`, review > 0 && `需复核 ${review} 份`, withdrawn > 0 && `撤销了批改 ${withdrawn} 份`].filter(Boolean).join("，")}
                    </div>
                  </div>
                  <Button variant="outline" size="xs" onClick={onStartGrading}>
                    开始
                  </Button>
                </li>
              )}
              {running > 0 && (
                <li className="flex items-center gap-2.5 py-2.5">
                  <span className="grid size-7 shrink-0 place-items-center rounded-md bg-paper-alt text-ink-4">
                    <Clock className="size-[13px]" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-ink-2">
                      {running} 份 AI 还在批改
                    </div>
                    <div className="mt-0.5 text-[11px] text-ink-5">
                      不用你动手，批完会自动出分
                    </div>
                  </div>
                </li>
              )}
              {graded > 0 && (
                <li className="flex items-center gap-2.5 py-2.5">
                  <span className="grid size-7 shrink-0 place-items-center rounded-md bg-sim-soft text-sim">
                    <Sparkles className="size-[13px]" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-ink-2">
                      AI 洞察已就绪
                    </div>
                    <div className="mt-0.5 text-[11px] text-ink-5">
                      共 {graded} 名学生已出分
                    </div>
                  </div>
                </li>
              )}
            </ul>
          )}
        </section>

        {/* 截止倒计时 */}
        <section className="rounded-xl border border-line bg-surface p-[18px]">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-ink">
            <Clock className="size-[14px]" />
            截止倒计时
          </div>
          <div
            className={`mt-2 text-[22px] font-bold tabular-nums ${
              countdown.tone === "danger"
                ? "text-danger"
                : countdown.tone === "warn"
                ? "text-warn"
                : "text-ink"
            }`}
          >
            {countdown.text}
          </div>
          <dl className="mt-3 space-y-1.5 text-[11.5px] text-ink-4">
            <div className="flex items-center gap-2">
              <Calendar className="size-3" />
              <dt>截止</dt>
              <dd className="font-medium text-ink-3">{dueLabel}</dd>
            </div>
            <div className="flex items-center gap-2">
              <Calendar className="size-3" />
              <dt>发布</dt>
              <dd className="font-medium text-ink-3">{publishedLabel}</dd>
            </div>
          </dl>
        </section>
      </div>
    </div>
  );
}

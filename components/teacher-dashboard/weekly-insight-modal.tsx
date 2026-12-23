"use client";

import Link from "next/link";

import { useEffect, useMemo, useState } from "react";
import { Loader2, RefreshCw, Sparkles, AlertCircle, Inbox, ArrowRight } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { FeatureOpen } from "@/lib/usage/track-client";
import { beijingDate } from "@/lib/utils/beijing-date";

export interface WeeklyInsightUiPayload {
  weakConceptsByCourse: Array<{
    courseId: string;
    courseTitle: string;
    concepts: Array<{
      tag: string;
      errorRate: number;
      exampleStudents: string[];
    }>;
  }>;
  classDifferences: Array<{
    classId: string;
    className: string;
    avgScore: number | null;
    summary: string;
  }>;
  studentClusters: Array<{
    label: string;
    size: number;
    characteristics: string;
  }>;
  upcomingClassRecommendations: Array<{
    scheduleSlotId: string;
    courseTitle: string;
    date: string;
    recommendation: string;
  }>;
  highlightSummary: string;
  // Unit 15: 服务端标记本次结果为空数据/AI 失败兜底
  emptyState?: boolean;
  aiUnavailable?: boolean;
}

export interface WeeklyInsightUiResult {
  payload: WeeklyInsightUiPayload;
  generatedAt: string | Date;
  windowStart: string | Date;
  windowEnd: string | Date;
  submissionCount: number;
  sampledSubmissionCount?: number;
  cached: boolean;
  modelUsed?: string | null;
  durationMs?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  costEstUSD?: number | null;
}

interface WeeklyInsightModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: WeeklyInsightUiResult | null;
  loading: boolean;
  error: string | null;
  onRegenerate: () => void;
}

function fmtDate(value: string | Date): string {
  const d = typeof value === "string" ? new Date(value) : value;
  if (Number.isNaN(d.getTime())) return "-";
  return beijingDate(d);
}

function fmtPercent(rate: number): string {
  if (Number.isNaN(rate)) return "-";
  return `${Math.round(rate * 100)}%`;
}

function fmtRelativeTime(value: string | Date, now: number): string {
  const d = typeof value === "string" ? new Date(value) : value;
  const ts = d.getTime();
  if (Number.isNaN(ts)) return "-";
  const diff = Math.max(0, now - ts);
  if (diff < 60_000) return "刚刚";
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  return `${days} 天前`;
}

function fmtModel(modelUsed: string | null | undefined): string | null {
  if (!modelUsed) return null;
  const parts = modelUsed.split(":");
  return parts.length > 1 ? parts.slice(1).join(":") : modelUsed;
}

const COOLDOWN_MS = 60_000;

export function WeeklyInsightModal({
  open,
  onOpenChange,
  data,
  loading,
  error,
  onRegenerate,
}: WeeklyInsightModalProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    if (!open) return;
    const tick = () => setNowMs(Date.now());
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [open]);

  const generatedAt = data?.generatedAt ?? null;
  const cooldownRemaining = useMemo(() => {
    if (!generatedAt) return 0;
    const generatedTs = new Date(generatedAt).getTime();
    if (Number.isNaN(generatedTs)) return 0;
    const remainingMs = generatedTs + COOLDOWN_MS - nowMs;
    return Math.max(0, Math.ceil(remainingMs / 1000));
  }, [generatedAt, nowMs]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        // Unit 16: 移动端近全屏 (w 占满 viewport)，桌面保留 sm:max-w-3xl
        className="max-h-[90vh] w-[calc(100vw-1rem)] overflow-y-auto sm:max-w-3xl"
      >
        <FeatureOpen feature="weekly_insight" />
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-ink">
            <Sparkles className="size-[16px] text-ochre" aria-hidden />
            本周洞察
          </DialogTitle>
          <DialogDescription className="text-ink-3">
            基于过去 7 天已批改并已公布的提交，结合接下来 7 天课表，生成跨课程 / 班级 / 任务的教学聚合视图。
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12">
            <Loader2 className="size-6 animate-spin text-ink-5" aria-label="加载中" />
            <p className="text-sm text-ink-4">正在生成本周洞察...</p>
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12">
            <AlertCircle className="size-6 text-danger" aria-hidden />
            <p className="text-sm text-danger">{error}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={onRegenerate}
              className="mt-2"
            >
              重试
            </Button>
          </div>
        ) : data ? (
          <div className="space-y-6">
            {/* 元数据条 */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-4">
              <span>
                时间窗口 {fmtDate(data.windowStart)} ~ {fmtDate(data.windowEnd)}
              </span>
              <span className="text-ink-5">·</span>
              <span>本周每人每任务取最新，共 {data.submissionCount} 份；AI 文本样本 {data.sampledSubmissionCount ?? "未记录"} 份</span>
              {data.cached && (
                <Badge variant="secondary" className="text-[11px]">
                  缓存
                </Badge>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-ink-5">
              {data.cached ? (
                <span>已缓存（{fmtDate(data.generatedAt)} 生成）</span>
              ) : (
                <>
                  {fmtModel(data.modelUsed) && (
                    <span>由 {fmtModel(data.modelUsed)} 生成</span>
                  )}
                  {data.durationMs != null && (
                    <>
                      <span className="text-ink-5">·</span>
                      <span>耗时 {(data.durationMs / 1000).toFixed(1)}s</span>
                    </>
                  )}
                  {(data.inputTokens != null || data.outputTokens != null) && (
                    <>
                      <span className="text-ink-5">·</span>
                      <span>
                        in {data.inputTokens ?? "—"} / out {data.outputTokens ?? "—"} tokens
                      </span>
                    </>
                  )}
                  <span className="text-ink-5">·</span>
                  <span>生成于 {fmtRelativeTime(data.generatedAt, nowMs)}</span>
                </>
              )}
            </div>

            {/* Unit 15: emptyState / 4 数组全空 → 显示 CTA 卡引导老师去发布 */}
            {data.submissionCount === 0 && (data.payload.emptyState === true ||
              (data.payload.weakConceptsByCourse.length === 0 &&
                data.payload.classDifferences.length === 0 &&
                data.payload.studentClusters.length === 0 &&
                data.payload.upcomingClassRecommendations.length === 0)) && (
              <section className="rounded-lg border border-line p-5 bg-paper-alt">
                <div className="mb-2 flex items-center gap-2 text-ink">
                  <Inbox className="size-4 text-ink-4" aria-hidden />
                  <h3 className="text-[14px] font-semibold">本周尚无可聚合数据</h3>
                </div>
                <p className="mb-3 text-[13px] leading-[1.6] text-ink-3">
                  {data.payload.highlightSummary ||
                    "本周尚无已批改且已公布的提交。"}
                </p>
                <p className="mb-3 text-[12.5px] leading-[1.6] text-ink-4">
                  请先在「已发布的任务」里公布学生成绩，再回来重新生成本周洞察。
                </p>
                <Link
                  href="/teacher/tasks?tab=published"
                  className="inline-flex items-center gap-1 rounded-md bg-brand px-3 py-1.5 text-[12.5px] font-medium text-white hover:bg-brand-deep"
                >
                  去已发布的任务
                  <ArrowRight className="size-3.5" aria-hidden />
                </Link>
              </section>
            )}

            {data.payload.aiUnavailable && (
              <section role="status" className="rounded-lg border border-line bg-paper-alt p-4 text-sm text-ink-3">
                AI 文字建议暂不可用，已保留程序计算的成绩统计。可稍后点击“重新生成”。
              </section>
            )}

            {/* Section 1: 本周亮点摘要 */}
            <section>
              <h3 className="mb-2 text-[14px] font-semibold text-ink">
                本周亮点摘要
              </h3>
              <div
                className="rounded-lg bg-paper-alt p-4 text-[13px] leading-[1.6] text-ink-2"
                style={{ border: "1px solid var(--fs-line)" }}
              >
                {data.payload.highlightSummary || "暂无摘要"}
              </div>
            </section>

            {/* Section 2: 相关任务低分学生占比 */}
            <section>
              <h3 className="mb-2 text-[14px] font-semibold text-ink">
                相关任务低分学生占比
              </h3>
              <p className="mb-3 text-xs text-ink-4">按涉及该概念的任务均分低于 60 计算，不等同于该知识点答错。</p>
              {data.payload.weakConceptsByCourse.length === 0 ? (
                <p className="text-[12.5px] text-ink-4">暂无相关任务均分低于 60 的学生</p>
              ) : (
                <div className="space-y-3">
                  {data.payload.weakConceptsByCourse.map((course) => (
                    <div
                      key={course.courseId}
                      className="rounded-lg bg-paper p-3"
                      style={{ border: "1px solid var(--fs-line)" }}
                    >
                      <div className="mb-2 text-[13px] font-medium text-ink">
                        {course.courseTitle}
                      </div>
                      {course.concepts.length === 0 ? (
                        <p className="text-[12px] text-ink-4">暂无</p>
                      ) : (
                        <ul className="space-y-1.5">
                          {course.concepts.map((c) => (
                            <li
                              key={`${course.courseId}-${c.tag}`}
                              className="flex flex-wrap items-center gap-2 text-[12.5px]"
                            >
                              <Badge variant="outline" className="text-[11px]">
                                {c.tag}
                              </Badge>
                              <span className="text-ink-3">
                                低分学生 {fmtPercent(c.errorRate)}
                              </span>
                              {c.exampleStudents.length > 0 && (
                                <span className="text-ink-4">
                                  · 涉及：{c.exampleStudents.slice(0, 3).join("、")}
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Section 3: 班级百分制均分 + 按均分分组 */}
            <section className="grid gap-4 md:grid-cols-2">
              <div>
                <h3 className="mb-2 text-[14px] font-semibold text-ink">
                  班级百分制均分
                </h3>
                {data.payload.classDifferences.length === 0 ? (
                  <p className="text-[12.5px] text-ink-4">暂无班级百分制均分数据</p>
                ) : (
                  <ul className="space-y-2">
                    {data.payload.classDifferences.map((c) => (
                      <li
                        key={c.classId}
                        className="rounded-md bg-paper p-3"
                        style={{ border: "1px solid var(--fs-line)" }}
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-[13px] font-medium text-ink">
                            {c.className}
                          </span>
                          <span className="text-[11px] text-ink-4">
                            均分 {c.avgScore !== null ? c.avgScore.toFixed(1) : "暂无"}
                          </span>
                        </div>
                        <p className="mt-1 text-[12px] leading-[1.5] text-ink-3">
                          {c.summary}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <h3 className="mb-2 text-[14px] font-semibold text-ink">
                  按均分分组
                </h3>
                {data.payload.studentClusters.length === 0 ? (
                  <p className="text-[12.5px] text-ink-4">暂无按均分分组数据</p>
                ) : (
                  <ul className="space-y-2">
                    {data.payload.studentClusters.map((c, i) => (
                      <li
                        key={`${c.label}-${i}`}
                        className="rounded-md bg-paper p-3"
                        style={{ border: "1px solid var(--fs-line)" }}
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-[13px] font-medium text-ink">
                            {c.label}
                          </span>
                          <span className="text-[11px] text-ink-4">
                            {c.size} 人
                          </span>
                        </div>
                        <p className="mt-1 text-[12px] leading-[1.5] text-ink-3">
                          {c.characteristics}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>

            {/* Section 4: 接下来 N 节课的教学建议 */}
            <section>
              <h3 className="mb-2 text-[14px] font-semibold text-ink">
                接下来课堂的教学建议
              </h3>
              {data.payload.upcomingClassRecommendations.length === 0 ? (
                <p className="text-[12.5px] text-ink-4">未来 7 天暂无相关课堂</p>
              ) : (
                <ul className="space-y-2">
                  {data.payload.upcomingClassRecommendations.map((u) => (
                    <li
                      key={u.scheduleSlotId}
                      className="rounded-md bg-brand-soft/40 p-3"
                      style={{ border: "1px solid var(--fs-line)" }}
                    >
                      <div className="flex flex-wrap items-baseline gap-2 text-[12.5px]">
                        <span className="font-medium text-ink">
                          {u.courseTitle}
                        </span>
                        <span className="text-ink-4">{u.date}</span>
                      </div>
                      <p className="mt-1 text-[12px] leading-[1.5] text-ink-2">
                        {u.recommendation}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        ) : (
          <p className="py-12 text-center text-sm text-ink-4">暂无数据</p>
        )}

        <div className="mt-2 flex flex-wrap justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={onRegenerate}
            disabled={loading || cooldownRemaining > 0}
            className="gap-1.5"
            title={
              cooldownRemaining > 0
                ? `请等待 ${cooldownRemaining}s 后再重新生成（避免频繁请求 AI）`
                : undefined
            }
          >
            <RefreshCw className="size-[12px]" aria-hidden />
            {cooldownRemaining > 0 ? `重新生成（${cooldownRemaining}s）` : "重新生成"}
          </Button>
          <Button
            variant="default"
            size="sm"
            onClick={() => onOpenChange(false)}
          >
            关闭
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

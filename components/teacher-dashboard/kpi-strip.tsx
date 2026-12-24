"use client";

import type { LucideIcon } from "lucide-react";
import {
  Users,
  FileCheck2,
  Clock,
  TrendingUp,
  Target,
  Info,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

type Tone = "brand" | "info" | "warn" | "success" | "danger";

const TONE_WRAP: Record<Tone, string> = {
  brand: "bg-brand-soft text-brand",
  info: "bg-info-soft text-info",
  warn: "bg-warn-soft text-warn",
  success: "bg-success-soft text-success",
  danger: "bg-danger-soft text-danger",
};

const TONE_VALUE: Record<Tone, string> = {
  brand: "text-ink",
  info: "text-ink",
  warn: "text-warn",
  success: "text-ink",
  danger: "text-ink",
};

interface KpiCellProps {
  label: string;
  value: string | number;
  sub?: React.ReactNode;
  icon: LucideIcon;
  tone: Tone;
  delta?: string | null;
  trendUp?: boolean;
  urgent?: boolean;
  /** 有了整张卡可点 */
  onClick?: () => void;
  actionLabel?: string;
}

function KpiCell({
  label,
  value,
  sub,
  icon: Icon,
  tone,
  delta,
  trendUp,
  urgent,
  onClick,
  actionLabel,
}: KpiCellProps) {
  const body = (
      <CardContent className="p-4">
        <div className="mb-2 flex items-center justify-between">
          <div className="text-[11.5px] font-medium text-ink-4">{label}</div>
          <div
            className={cn(
              "grid size-6 place-items-center rounded-md",
              TONE_WRAP[tone],
            )}
          >
            <Icon className="size-[13px]" />
          </div>
        </div>
        <div className="flex items-baseline gap-1.5">
          <div
            className={cn(
              "fs-num text-[26px] font-semibold tracking-[-0.03em]",
              urgent ? "text-warn" : TONE_VALUE[tone],
            )}
          >
            {value}
          </div>
          {delta && (
            <span className="fs-num text-[11px] font-semibold text-success">
              {delta}
            </span>
          )}
          {trendUp && (
            <TrendingUp className="size-[11px] text-success" />
          )}
        </div>
        {sub && <div className="mt-1 text-[11px] text-ink-4">{sub}</div>}
      </CardContent>
  );
  return (
    <Card className={cn("py-0 gap-0", onClick && "transition-colors hover:border-line-2 hover:bg-paper-alt")}>
      {onClick ? (
        <button type="button" onClick={onClick} aria-label={actionLabel} className="block w-full rounded-xl text-left">
          {body}
        </button>
      ) : (
        body
      )}
    </Card>
  );
}

export interface KpiStripData {
  classCount: number;
  studentCount: number;
  submittedThisWeek: number;
  submittedDelta: number | null;
  completionRate: number | null;
  pendingCount: number;
  /** 已批改、还没公布的成绩（体检 D7） */
  unreleasedCount: number;
  /** 已出分、不会自动公布、要老师逐份公布的（不算进「需审核」的数字，只在小字里提醒） */
  heldUnreleasedCount?: number;
  pendingHint: string | null;
  avgScore: number | null;
  avgScoreDelta: number | null;
  weakInstanceCount: number;
}

export function KpiStrip({ data, onReviewClick }: { data: KpiStripData; onReviewClick?: () => void }) {
  const reviewTotal = data.pendingCount + data.unreleasedCount;
  const held = data.heldUnreleasedCount ?? 0;
  const heldSub = held > 0 ? `${held} 份不会自动公布` : null;
  const deltaLabel =
    data.submittedDelta != null && data.submittedDelta > 0
      ? `+${data.submittedDelta}`
      : null;

  // 完成率 sub-text 含口径解释 tooltip；与「数据洞察」同一口径：按人数（体检 4-8）。
  const completionSub: React.ReactNode =
    data.completionRate != null ? (
      <span className="inline-flex items-center gap-1">
        <span>完成率 {data.completionRate}%</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="完成率口径说明"
              className="inline-flex size-3.5 items-center justify-center rounded-full text-ink-4 hover:text-ink-3"
            >
              <Info className="size-3" />
            </button>
          </TooltipTrigger>
          <TooltipContent
            side="bottom"
            align="start"
            className="max-w-[280px] whitespace-normal text-left leading-relaxed"
          >
            完成率 = 交过的学生人次 ÷ 应交的学生人次（全部课程里进行中的任务，逐个按班级人数累计，同一学生交多次只算一次）。「数据洞察」只看一门课，也包括已关闭的任务，两个数可能不一样。
          </TooltipContent>
        </Tooltip>
      </span>
    ) : (
      "暂无提交"
    );

  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      <KpiCell
        label="在教班级"
        value={data.classCount}
        sub={data.studentCount > 0 ? `共 ${data.studentCount} 名学生` : "—"}
        icon={Users}
        tone="brand"
      />
      <KpiCell
        label="本周提交"
        value={data.submittedThisWeek}
        sub={completionSub}
        icon={FileCheck2}
        tone="info"
        delta={deltaLabel}
      />
      <KpiCell
        label="需审核"
        value={reviewTotal}
        sub={
          data.unreleasedCount > 0
            ? `待批 ${data.pendingCount} · 待公布 ${data.unreleasedCount}${heldSub ? ` · 另有 ${heldSub}` : ""}`
            : heldSub
              ? `${data.pendingCount > 0 ? `待批 ${data.pendingCount} · ` : ""}${heldSub}，点开看`
              : data.pendingHint ?? (data.pendingCount > 0 ? "按时间排序" : "暂无待审核")
        }
        icon={Clock}
        tone="warn"
        urgent={reviewTotal > 0 || held > 0}
        onClick={onReviewClick}
        actionLabel="需审核：查看待公布的成绩"
      />
      <KpiCell
        label="薄弱任务"
        value={data.weakInstanceCount}
        sub={
          data.weakInstanceCount > 0
            ? "低均分，建议讲解"
            : "暂无薄弱任务"
        }
        icon={Target}
        tone="danger"
      />
    </div>
  );
}

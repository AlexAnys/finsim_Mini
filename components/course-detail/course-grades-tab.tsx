"use client";

import { useMemo, useState } from "react";
import { Trophy } from "lucide-react";
import { SubmissionRow } from "@/components/grades/submission-row";
import { EvaluationPanel } from "@/components/grades/evaluation-panel";
import { buildTrendMap, type GradeRow } from "@/lib/utils/grades-transforms";

interface CourseGradesTabProps {
  /** 这门课的提交（已按课程筛好，按提交时间倒序） */
  rows: GradeRow[];
  /** 与课程页顶部、「我的成绩」同一算法（服务端 gradeStats） */
  releasedCount: number;
  avgPercent: number | null;
  error?: string | null;
}

/** 课程页「成绩」：这门课的提交和评语，和「我的成绩」页同一套列表与详情（审计 D4）。 */
export function CourseGradesTab({ rows, releasedCount, avgPercent, error }: CourseGradesTabProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const trendMap = useMemo(() => buildTrendMap(rows), [rows]);
  const selected = rows.find((r) => r.id === selectedId) ?? rows[0] ?? null;

  if (error) {
    return <p className="py-16 text-center text-sm text-danger">{error}</p>;
  }
  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-16 text-sm text-ink-4">
        <Trophy className="size-10 text-ink-5" />
        这门课还没有提交记录
      </div>
    );
  }
  return (
    <div className="mt-7 space-y-4">
      <p className="text-[13px] text-ink-4">
        {rows.length} 次提交 · 已公布 {releasedCount} 次
        {avgPercent != null && releasedCount > 0 ? ` · 平均 ${avgPercent} 分（百分制）` : ""}
      </p>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div className="overflow-hidden rounded-[14px] border border-line bg-paper shadow-fs">
          {rows.map((row) => {
            const isReleased = row.analysisStatus === "released" && row.score !== null;
            return (
              <SubmissionRow
                key={row.id}
                row={row}
                selected={selected?.id === row.id}
                onSelect={setSelectedId}
                trendDelta={isReleased && row.evaluation ? trendMap[row.id] ?? null : null}
              />
            );
          })}
        </div>
        <EvaluationPanel row={selected} />
      </div>
    </div>
  );
}

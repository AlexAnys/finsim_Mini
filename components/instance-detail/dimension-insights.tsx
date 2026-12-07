"use client";

import { useEffect, useState } from "react";
import { ChevronRight, Loader2, TrendingDown } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ObjectiveHealthPanel, type ObjectiveStats } from "@/components/instance-detail/objective-health-panel";

/**
 * 体检 D1 / 1-9：原「教学洞察」页和课程「数据分析」各有一份的维度分析，合成这一份。
 * 数据来自 /api/lms/task-instances/[id]/insights（AI 批改按评分标准逐项给的分和评语）。
 */

interface CriterionScore {
  studentId: string;
  studentName: string;
  score: number;
  maxScore: number;
  comment: string;
}

export interface CriterionStat {
  criterionId: string;
  criterionName: string;
  maxPoints: number;
  description: string | null;
  avgScore: number;
  scores: CriterionScore[];
  weakStudents: CriterionScore[];
}

export interface InsightsData {
  stats: { gradedCount: number };
  distribution: Array<{ range: string; count: number }>;
  criteriaStats: CriterionStat[];
  weaknessByDimension: CriterionStat[];
  submissions: Array<{ id: string; studentId: string; status: string }>;
}

interface TranscriptMessage {
  id?: string;
  role: string;
  text: string;
}

interface EvidenceData {
  studentName: string;
  criterionName: string;
  score: number;
  maxScore: number;
  comment: string;
  transcript: TranscriptMessage[];
  feedback: string;
}

function findSubmissionId(data: InsightsData, studentId: string): string | null {
  return data.submissions.find((s) => s.studentId === studentId && s.status === "graded")?.id ?? null;
}

function ratioTone(ratio: number) {
  if (ratio > 0.7) return { bar: "bg-green-500", text: "text-green-600" };
  if (ratio >= 0.5) return { bar: "bg-orange-500", text: "text-orange-600" };
  return { bar: "bg-red-500", text: "text-red-600" };
}

/** 各维度得分 + 薄弱维度里的学生（点开看这一项的 AI 评语、总评和对话记录） */
export function DimensionInsights({ data }: { data: InsightsData }) {
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const [evidence, setEvidence] = useState<EvidenceData | null>(null);

  async function openEvidence(submissionId: string, studentName: string, criterion: CriterionStat) {
    setEvidenceOpen(true);
    setEvidenceLoading(true);
    setEvidence(null);
    try {
      const res = await fetch(`/api/submissions/${submissionId}`);
      const json = await res.json();
      if (!json.success) {
        toast.error("加载提交详情失败");
        setEvidenceOpen(false);
        return;
      }
      const sub = json.data;
      const detail = sub.simulationSubmission ?? sub.quizSubmission ?? sub.subjectiveSubmission ?? null;
      const transcript: TranscriptMessage[] = (sub.simulationSubmission?.transcript as TranscriptMessage[]) || [];
      const evaluation = detail?.evaluation as
        | { feedback?: string; rubricBreakdown?: Array<{ criterionId: string; score?: number; maxScore?: number; comment?: string }> }
        | null
        | undefined;
      const item = evaluation?.rubricBreakdown?.find((b) => b.criterionId === criterion.criterionId);
      setEvidence({
        studentName,
        criterionName: criterion.criterionName,
        score: item?.score ?? 0,
        maxScore: item?.maxScore ?? 0,
        comment: item?.comment ?? "",
        transcript,
        feedback: evaluation?.feedback ?? "",
      });
    } catch {
      toast.error("网络错误");
      setEvidenceOpen(false);
    } finally {
      setEvidenceLoading(false);
    }
  }

  if (data.criteriaStats.length === 0 && data.weaknessByDimension.length === 0) return null;

  return (
    <>
      {data.criteriaStats.length > 0 && (
        <section className="rounded-xl border border-line bg-surface p-5">
          <h2 className="mb-3 text-sm font-semibold text-ink">各维度得分</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {data.criteriaStats.map((cs) => {
              const ratio = cs.maxPoints > 0 ? cs.avgScore / cs.maxPoints : 0;
              const tone = ratioTone(ratio);
              return (
                <div key={cs.criterionId} className="space-y-2 rounded-lg border p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium">{cs.criterionName}</span>
                    <Badge variant="outline" className="shrink-0 text-xs">
                      满分 {cs.maxPoints}
                    </Badge>
                  </div>
                  {cs.description && <p className="text-xs text-muted-foreground">{cs.description}</p>}
                  <div className="flex items-center gap-2">
                    <div className="h-2 flex-1 overflow-hidden rounded bg-muted">
                      <div className={`h-full rounded ${tone.bar}`} style={{ width: `${Math.round(ratio * 100)}%` }} />
                    </div>
                    <span className={`text-xs font-semibold ${tone.text}`}>
                      {cs.avgScore}/{cs.maxPoints}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {data.weaknessByDimension.length > 0 && (
        <section className="rounded-xl border border-line bg-surface p-5">
          <h2 className="mb-1 flex items-center gap-1.5 text-sm font-semibold text-ink">
            <TrendingDown className="size-4" />
            薄弱维度和学生
          </h2>
          <p className="mb-3 text-[11px] text-ink-5">点学生名字看这一项的 AI 评语和对话记录</p>
          <div className="divide-y">
            {data.weaknessByDimension.map((ws) => {
              const ratio = ws.maxPoints > 0 ? ws.avgScore / ws.maxPoints : 0;
              return (
                <div key={ws.criterionId} className="space-y-1.5 py-3 first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium">{ws.criterionName}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      均分 {ws.avgScore}/{ws.maxPoints}（{Math.round(ratio * 100)}%）
                    </span>
                  </div>
                  {ws.weakStudents.map((student) => {
                    const subId = findSubmissionId(data, student.studentId);
                    return (
                      <button
                        key={student.studentId}
                        type="button"
                        className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs transition-colors hover:bg-muted"
                        disabled={!subId}
                        onClick={() => subId && openEvidence(subId, student.studentName, ws)}
                      >
                        <span className="w-20 truncate text-muted-foreground">{student.studentName}</span>
                        <span className="font-medium">
                          {student.score}/{student.maxScore}
                        </span>
                        {student.comment && <span className="flex-1 truncate text-muted-foreground">{student.comment}</span>}
                        {subId && <ChevronRight className="ml-auto size-3 shrink-0 text-muted-foreground" />}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </section>
      )}

      <Sheet open={evidenceOpen} onOpenChange={setEvidenceOpen}>
        <SheetContent className="w-full sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>{evidence ? `${evidence.studentName} · ${evidence.criterionName}` : "加载中..."}</SheetTitle>
          </SheetHeader>
          {evidenceLoading ? (
            <div className="flex items-center justify-center py-20">
              <Loader2 className="size-6 animate-spin text-muted-foreground" />
            </div>
          ) : evidence ? (
            <ScrollArea className="h-[calc(100vh-8rem)] px-4">
              <div className="space-y-4 pb-6">
                <div className="space-y-1 rounded-lg border p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">{evidence.criterionName}</span>
                    <Badge variant="outline">
                      {evidence.score}/{evidence.maxScore}
                    </Badge>
                  </div>
                  {evidence.comment && <p className="text-sm text-muted-foreground">{evidence.comment}</p>}
                </div>
                {evidence.feedback && (
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-muted-foreground">AI 总体评语</p>
                    <p className="text-sm">{evidence.feedback}</p>
                  </div>
                )}
                {evidence.transcript.length > 0 && (
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-muted-foreground">对话记录</p>
                    <div className="space-y-2">
                      {evidence.transcript.map((msg, idx) => {
                        const fromStudent = msg.role === "student" || msg.role === "user";
                        return (
                          <div
                            key={msg.id || idx}
                            className={`rounded-lg px-3 py-2 text-sm ${fromStudent ? "ml-6 bg-blue-50" : "mr-6 bg-muted"}`}
                          >
                            <p className="mb-0.5 text-xs font-medium text-muted-foreground">{fromStudent ? "学生" : "AI"}</p>
                            <p className="whitespace-pre-wrap">{msg.text}</p>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
                {evidence.transcript.length === 0 && !evidence.feedback && (
                  <p className="py-4 text-center text-sm text-muted-foreground">暂无详细记录</p>
                )}
              </div>
            </ScrollArea>
          ) : null}
        </SheetContent>
      </Sheet>
    </>
  );
}

/** 任务详情「数据分析」标签里的维度分析和客观体检（原「教学洞察」页内容） */
export function TaskDimensionInsights({ instanceId }: { instanceId: string }) {
  const [data, setData] = useState<InsightsData | null>(null);
  const [objectiveStats, setObjectiveStats] = useState<ObjectiveStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let aborted = false;
    async function load() {
      try {
        const [insightsRes, objectiveRes] = await Promise.all([
          fetch(`/api/lms/task-instances/${instanceId}/insights`),
          fetch(`/api/lms/task-instances/${instanceId}/objective-stats`).catch(() => null),
        ]);
        const json = await insightsRes.json();
        // 客观体检只对模拟对话有内容；取不到不影响维度分析
        const objective = await objectiveRes?.json().catch(() => null);
        if (aborted) return;
        if (!json.success) setError(json.error?.message || "维度分析加载失败");
        else setData(json.data);
        if (objective?.success) setObjectiveStats(objective.data);
      } catch {
        if (!aborted) setError("网络错误，维度分析没有加载出来");
      }
    }
    load();
    return () => {
      aborted = true;
    };
  }, [instanceId]);

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!data) {
    return (
      <div className="flex items-center justify-center py-6 text-sm text-muted-foreground">
        <Loader2 className="mr-2 size-4 animate-spin" />
        加载维度分析...
      </div>
    );
  }
  return (
    <>
      <DimensionInsights data={data} />
      {objectiveStats && <ObjectiveHealthPanel stats={objectiveStats} />}
    </>
  );
}

"use client";

import { useEffect, useMemo, useState } from "react";
import { evidenceSource } from "@/lib/learning/evidence-label";
import {
  Loader2,
  Sparkles,
  Save,
  SkipForward,
  ChevronRight,
  Paperclip,
  TimerOff,
  Undo2,
  MessagesSquare,
} from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetDescription,
  SheetHeader,
} from "@/components/ui/sheet";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { buildLatePenaltyDisplay } from "@/lib/utils/late-penalty";
import { countStudentTurns } from "@/lib/utils/transcript-stats";
import { SpendingCardReview } from "@/components/student-card/spending-card-review";
import { checkSpendingCard, parseStoredSpendingCard } from "@/lib/student-card/spending";
import { reportUsage } from "@/lib/hooks/use-feature";
import { ObjectiveBehaviorCard } from "@/components/instance-detail/objective-behavior-card";
import { QuizAnswers, quizAnswerRows, type StoredQuizAnswer, type StoredQuizQuestion } from "@/components/instance-detail/quiz-answers";
import { describeUngradeEffect } from "@/components/instance-detail/progress-groups";
import { gradePayload, gradingForm, hasUnsavedGrade, lateSaveNote, type GradeEvaluation, type ScoringCriterion } from "@/components/instance-detail/grading-form";

interface SubmissionDetail {
  id: string;
  status: string;
  score: number | null;
  maxScore: number | null;
  taskType: string;
  /** 对话记录和系统记录对不上：AI 先不给分，老师评分保存后清除 */
  reviewReason?: string | null;
  /** 老师撤回过公布（或以前撤销批改时留下的）：重新出分后也不会自动公布 */
  releaseSuppressedAt?: string | null;
  student: { id: string; name: string };
  task: {
    id: string;
    taskName: string;
    taskType: string;
    scoringCriteria?: ScoringCriterion[];
    simulationConfig?: { customerProfile?: string | null } | null;
    quizConfig?: unknown;
    quizQuestions?: StoredQuizQuestion[];
    subjectiveConfig?: { prompt?: string | null } | null;
  };
  simulationSubmission?: {
    transcript?: Array<{ id?: string; role: string; text: string; timestamp?: string }> | null;
    evaluation?: GradeEvaluation | null;
    /** 学生作答卡（试做功能）：提交时存的设置、填写内容和核对结果 */
    studentCard?: unknown;
    // S4b: 客观行为卡数据源（getSubmissionById 已 include；assets 嵌套 sections.items）
    assets?: unknown;
    conceptTags?: string[] | null;
  } | null;
  quizSubmission?: {
    answers?: StoredQuizAnswer[] | null;
    evaluation?: GradeEvaluation | null;
  } | null;
  subjectiveSubmission?: {
    textAnswer?: string | null;
    evaluation?: GradeEvaluation | null;
    attachments?: Array<{ id: string; fileName: string; filePath: string; fileSize: number; contentType: string }>;
  } | null;
}

function fileDownloadUrl(filePath: string) {
  return `/api/files/${filePath.split("/").map(encodeURIComponent).join("/")}`;
}

export interface GradingDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  submissionId: string | null;
  showAiSuggestion: boolean;
  onSaved: (submissionId: string) => void;
  onNext?: (currentId: string) => void;
  /** 这个任务的公布方式：撤销批改的确认框要说清重新出分后学生什么时候看得到 */
  releaseMode?: "auto" | "manual" | null;
  autoReleaseAt?: string | null;
}

export function GradingDrawer({
  open,
  onOpenChange,
  submissionId,
  showAiSuggestion,
  onSaved,
  onNext,
  releaseMode,
  autoReleaseAt,
}: GradingDrawerProps) {
  const [detail, setDetail] = useState<SubmissionDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [criteriaScores, setCriteriaScores] = useState<Record<string, number>>({});
  // 没有评分维度的（测验）只填一个总分
  const [plainScore, setPlainScore] = useState(0);
  // 老师动过分数才按界面上的合计保存；没动就只改评语，得分不变（还没出分、迟交扣过分的，没动就保留扣过的分）
  const [scoreTouched, setScoreTouched] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [saving, setSaving] = useState(false);
  const [showAi, setShowAi] = useState(showAiSuggestion);
  // Unit 5b: 撤销批改 confirm
  const [ungradeOpen, setUngradeOpen] = useState(false);
  const [ungrading, setUngrading] = useState(false);
  // 保存前发现这份的处理状态变了（比如 AI 刚批完）：重新载入再让老师确认
  const [reloadKey, setReloadKey] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  // 填了没保存就要离开：先问一句，记着他本来要关掉还是跳过
  const [leaving, setLeaving] = useState<"close" | "skip" | null>(null);

  useEffect(() => {
    setShowAi(showAiSuggestion);
  }, [showAiSuggestion]);

  useEffect(() => {
    let cancelled = false;
    if (!open || !submissionId) {
      setDetail(null);
      setError(null);
      setNotice(null);
      setCriteriaScores({});
      setPlainScore(0);
      setScoreTouched(false);
      setFeedback("");
      return;
    }
    setLoading(true);
    setError(null);
    fetch(`/api/submissions/${submissionId}`)
      .then((r) => r.json())
      .then((j) => {
        if (cancelled) return;
        if (!j.success) {
          setError(j.error?.message || "加载失败");
          return;
        }
        const d = j.data as SubmissionDetail;
        setDetail(d);
        const initial = gradingForm(d);
        setCriteriaScores(initial.scores);
        setPlainScore(initial.plainScore);
        setScoreTouched(false);
        setFeedback(initial.feedback);
      })
      .catch(() => {
        if (!cancelled) setError("网络错误，请稍后重试");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, submissionId, reloadKey]);

  // 换一份时清掉上一份的提示
  useEffect(() => {
    setNotice(null);
    setLeaving(null);
  }, [submissionId]);

  // AI 正在后台批改：不让人工分数插进去，可以先跳过（只防在途重复处理）
  const gradingNow = detail?.status === "grading";

  const form = useMemo(() => (detail ? gradingForm(detail) : null), [detail]);
  const evaluation = form?.evaluation ?? null;
  const criteria = useMemo(() => form?.criteria ?? [], [form]);
  const totalMax = form?.totalMax ?? 100;
  const totalScore = useMemo(
    () =>
      criteria.length === 0
        ? plainScore
        : Math.round(criteria.reduce((sum, c) => sum + (criteriaScores[c.id] ?? 0), 0) * 100) / 100,
    [criteria, criteriaScores, plainScore]
  );
  const saved = form?.saved ?? null;
  // 没动分数就保存时会留住的得分：已经出的分，或还没出分、迟交扣过的分
  const kept = saved ?? form?.lateKept ?? null;
  const showsOtherScore = !!kept && !scoreTouched && (kept.score !== totalScore || kept.maxScore !== totalMax);
  // 迟交扣过分的：现在点保存会存成多少分、迟交分还扣不扣（保存按钮旁边一直看得到）
  const lateNote = form ? lateSaveNote(form, { scores: criteriaScores, total: totalScore, scoreTouched }) : null;
  const untouchedKeepsLate = !!form && !!lateSaveNote(form, { scores: form.scores, total: totalScore, scoreTouched: false })?.keepsPenalty;

  // S1 (P1): AI 评分建议的 totalScore 是扣分后分（85→68），rubric 维度之和是原始分（85）。
  // 展示扣分行解释二者差额；applied=false / 缺失 → null（不渲染）。
  const latePenalty = useMemo(() => buildLatePenaltyDisplay(evaluation), [evaluation]);

  const handleScoreChange = (criterionId: string, value: number, max: number) => {
    setScoreTouched(true);
    setCriteriaScores((prev) => ({
      ...prev,
      [criterionId]: Math.max(0, Math.min(max, value)),
    }));
  };

  // 改了又不想改：回到刚打开时的分数，保存时照「没动分数」算
  const restoreScores = () => {
    if (!form) return;
    setCriteriaScores(form.scores);
    setPlainScore(form.plainScore);
    setScoreTouched(false);
  };

  // 换下一份、还没载入时，界面上留着的是上一份（已经存过或说了不要）的内容，不算没保存
  const unsaved = open && !loading && detail?.id === submissionId && !!form && hasUnsavedGrade(form, { scoreTouched, feedback });
  const leave = (how: "close" | "skip") => {
    setLeaving(null);
    if (how === "skip" && detail) onNext?.(detail.id);
    else onOpenChange(false);
  };
  const askToLeave = (how: "close" | "skip") => {
    if (saving) return;
    if (unsaved) setLeaving(how);
    else leave(how);
  };

  // 刷新、关掉浏览器标签页：由浏览器自己问，文字改不了
  useEffect(() => {
    if (!unsaved) return;
    const ask = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "unsaved"; // 旧一点的浏览器只认这个
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [unsaved]);

  const handleUngrade = async () => {
    if (!detail) return;
    setUngrading(true);
    try {
      const res = await fetch(`/api/submissions/${detail.id}/ungrade`, {
        method: "POST",
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error?.message || "撤销失败");
        return;
      }
      toast.success("已撤销批改");
      onSaved(detail.id); // 复用 onSaved 回调让外层刷新列表
      setUngradeOpen(false);
      onOpenChange(false);
    } catch {
      toast.error("网络错误，请稍后重试");
    } finally {
      setUngrading(false);
    }
  };

  const handleSave = async (afterSave?: "next" | "close") => {
    if (!detail || !form || gradingNow) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      // 带上打开时看到的处理状态，服务端锁行后核对：打开后 AI 开始批改或刚批完，都不拿旧表单覆盖
      const res = await fetch(`/api/submissions/${detail.id}/grade`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...gradePayload(form, { scores: criteriaScores, total: totalScore, scoreTouched, feedback }),
          expectedStatus: detail.status,
        }),
      });
      const json = await res.json();
      if (!json.success) {
        if (json.error?.code === "SUBMISSION_GRADING_IN_PROGRESS") {
          setDetail({ ...detail, status: "grading" });
          return;
        }
        if (json.error?.code === "SUBMISSION_STATUS_CHANGED") {
          setNotice("这份的处理状态刚变了（可能 AI 刚批改完），已重新载入，你刚填的没有存上，请核对后再填一次。");
          setReloadKey((k) => k + 1);
          return;
        }
        setError(json.error?.message || "保存失败");
        return;
      }
      onSaved(detail.id);
      if (afterSave === "next" && onNext) {
        onNext(detail.id);
      } else {
        onOpenChange(false);
      }
    } catch {
      setError("网络错误，请稍后重试");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
    <Sheet open={open} onOpenChange={(next) => (next ? onOpenChange(true) : askToLeave("close"))}>
      <SheetContent
        side="right"
        data-grading-drawer=""
        className="w-full max-w-[1000px] sm:max-w-[1000px] p-0 gap-0"
      >
        <SheetHeader className="border-b border-line p-4">
          <SheetTitle className="text-base">
            {detail
              ? `批改：${detail.student.name}`
              : submissionId
              ? "加载中..."
              : "批改面板"}
          </SheetTitle>
          <SheetDescription className="text-xs text-ink-4">
            {detail?.task.taskName} · {taskTypeLabel(detail?.task.taskType)}
          </SheetDescription>
        </SheetHeader>

        {loading ? (
          <div className="flex flex-1 items-center justify-center">
            <Loader2 className="size-5 animate-spin text-ink-5" />
            <span className="ml-2 text-sm text-ink-4">加载中...</span>
          </div>
        ) : error && !detail ? (
          <div className="flex flex-1 items-center justify-center text-sm text-danger">
            {error}
          </div>
        ) : !detail ? (
          <div className="flex flex-1 items-center justify-center text-sm text-ink-4">
            未选择提交
          </div>
        ) : (
          <div className="grid flex-1 grid-cols-1 overflow-hidden md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            {/* Left: answer */}
            <section className="flex min-h-0 flex-col overflow-y-auto border-r border-line bg-paper-alt p-4">
              <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-[0.6px] text-ink-5">
                学生答卷
              </h3>
              <AnswerPanel detail={detail} />
            </section>

            {/* Right: scoring */}
            <section className="flex min-h-0 flex-col overflow-y-auto bg-surface">
              <div className="space-y-4 p-4">
                {detail.reviewReason && (
                  <div className="rounded-lg border border-warn/40 bg-warn-soft p-3 text-[12.5px] text-ink-2" data-testid="review-reason-banner">
                    <p className="font-semibold text-warn">需复核：AI 已先不给分</p>
                    <p className="mt-1">{detail.reviewReason}</p>
                    <p className="mt-1 text-ink-4">请看左边的对话核对上面的原因后手动评分（可参考 AI 评分建议）；保存评分后这份作答就可以公布。</p>
                  </div>
                )}
                {detail.status === "failed" && (
                  <p role="status" className="rounded-lg border border-danger/20 bg-danger-soft p-3 text-[12.5px] text-danger">
                    {form?.failedHint}
                  </p>
                )}
                {evaluation && showAiSuggestion && (
                  <div className="rounded-lg border border-line bg-sim-soft/40 p-3">
                    <div className="mb-1.5 flex items-center justify-between">
                      <div className="flex items-center gap-1.5 text-[12px] font-semibold text-sim">
                        <Sparkles className="size-3" />
                        {evaluation.gradedByTeacher ? "上次保存的评分" : "AI 评分建议"}
                        {typeof evaluation.confidence === "number" && (
                          <span
                            className="ml-1 rounded bg-sim/10 px-1.5 py-0.5 text-[10px] font-medium tabular-nums"
                            title="AI 置信度"
                          >
                            置信度 {Math.round(evaluation.confidence * 100)}%
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        className="text-[10px] text-ink-5 hover:underline"
                        onClick={() => setShowAi((s) => !s)}
                      >
                        {showAi ? "折叠" : "展开"}
                      </button>
                    </div>
                    {showAi && (
                      <div>
                        <div className="text-[12px] text-ink-3">
                          {evaluation.gradedByTeacher ? "总分" : "AI 总分"}{" "}
                          <b className="tabular-nums text-ink">
                            {evaluation.totalScore ?? "-"}
                          </b>
                          {evaluation.maxScore != null && (
                            <span className="text-ink-5">
                              {" "}
                              /{evaluation.maxScore}
                            </span>
                          )}
                        </div>
                        {/* S1 (P1): 迟交扣分明细 — 解释「维度之和（原始分）」与「AI 总分（扣分后）」差额 */}
                        {latePenalty && (
                          <div className="mt-1.5 rounded-md border border-warn/30 bg-warn-soft/60 px-2 py-1.5 text-[11px] text-ink-3">
                            <div className="mb-0.5 flex items-center gap-1 font-semibold text-warn">
                              <TimerOff className="size-3" aria-hidden="true" />
                              {latePenalty.label}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5 tabular-nums">
                              <span>
                                原始 <b className="text-ink">{latePenalty.originalScore}</b>
                              </span>
                              <span className="text-ink-5">→</span>
                              <span className="text-danger">
                                −{latePenalty.penaltyAmount}（{latePenalty.ratePercent}%）
                              </span>
                              <span className="text-ink-5">→</span>
                              <span>
                                最终 <b className="text-ink">{latePenalty.adjustedScore}</b>
                              </span>
                            </div>
                            <div className="mt-0.5 text-[10px] leading-relaxed text-ink-5">
                              {criteria.length > 0 ? "下方各维度为扣分前原始分（合计 = 原始得分）。" : "下方总分是扣过迟交的分。"}
                              {untouchedKeepsLate && "不改分数直接保存，保留扣过迟交的分；"}
                              改了分数，以你给的{criteria.length > 0 ? "合计" : "总分"}为准，不再扣迟交分。
                            </div>
                          </div>
                        )}
                        {evaluation.feedback && (
                          <p className="mt-1.5 line-clamp-3 text-[11.5px] leading-relaxed text-ink-4">
                            {evaluation.feedback}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* S4b: 个体客观行为卡 — 仅 simulation 提交，与上方 AI 评分并列对照 */}
                {detail.task.taskType === "simulation" && detail.simulationSubmission && (
                  <ObjectiveBehaviorCard
                    transcript={detail.simulationSubmission.transcript}
                    assets={detail.simulationSubmission.assets}
                    conceptTags={detail.simulationSubmission.conceptTags}
                    evaluation={evaluation}
                  />
                )}

                <div>
                  <div className="mb-2 flex items-center justify-between text-[12px] font-semibold uppercase tracking-[0.6px] text-ink-5">
                    <span>评分维度</span>
                    <span className="text-ink-3 normal-case tracking-normal">
                      合计 <b className="tabular-nums text-ink">{totalScore}</b>
                      <span className="text-ink-5"> / {totalMax}</span>
                    </span>
                  </div>
                  {showsOtherScore && kept && (
                    <p role="status" className="mb-2 rounded-md border border-warn/30 bg-warn-soft/60 px-2.5 py-2 text-[11.5px] leading-relaxed text-ink-3">
                      {saved ? "现在的得分是" : "扣过迟交的得分是"} <b className="tabular-nums text-ink">{kept.score} / {kept.maxScore}</b>
                      {lateNote?.keepsPenalty && `（已扣迟交 ${lateNote.ratePercent}%）`}。不改分数直接保存，{saved ? "得分不变" : "就是这个分"}；改了任何一项，就以合计为准{lateNote?.keepsPenalty && "，不再扣迟交分"}。
                      <button type="button" className="ml-1 text-brand underline underline-offset-2" onClick={() => setScoreTouched(true)}>
                        直接用合计 {totalScore}
                      </button>
                    </p>
                  )}
                  {criteria.length === 0 ? (
                    <label className="flex items-center justify-between gap-2 rounded-md border border-line p-2.5 text-[12.5px] font-medium text-ink-2">
                      总分
                      <span className="flex items-center gap-1">
                        <Input
                          type="number"
                          min={0}
                          max={totalMax}
                          step={0.5}
                          value={plainScore}
                          onChange={(e) => {
                            setScoreTouched(true);
                            setPlainScore(Math.max(0, Math.min(totalMax, parseFloat(e.target.value) || 0)));
                          }}
                          className="h-8 w-16 text-right text-sm tabular-nums"
                        />
                        <span className="text-[11px] text-ink-5">/ {totalMax}</span>
                      </span>
                    </label>
                  ) : (
                    <div className="space-y-2.5">
                      {criteria.map((c) => {
                        const aiScore = evaluation?.rubricBreakdown?.find(
                          (b) => b.criterionId === c.id
                        );
                        return (
                          <div
                            key={c.id}
                            className="rounded-md border border-line p-2.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-[12.5px] font-medium text-ink-2">
                                  {c.name}
                                </div>
                                {c.description && (
                                  <div className="mt-0.5 text-[10.5px] leading-relaxed text-ink-5">
                                    {c.description}
                                  </div>
                                )}
                              </div>
                              <div className="flex items-center gap-1">
                                <Input
                                  type="number"
                                  min={0}
                                  max={c.maxPoints}
                                  step={0.5}
                                  value={criteriaScores[c.id] ?? 0}
                                  onChange={(e) =>
                                    handleScoreChange(
                                      c.id,
                                      parseFloat(e.target.value) || 0,
                                      c.maxPoints
                                    )
                                  }
                                  className="h-8 w-16 text-right text-sm tabular-nums"
                                />
                                <span className="text-[11px] text-ink-5">
                                  / {c.maxPoints}
                                </span>
                              </div>
                            </div>
                            {aiScore && showAiSuggestion && showAi && (
                              <div className="mt-1.5 space-y-1">
                                <div className="text-[10.5px] text-sim">
                                  {evaluation?.gradedByTeacher ? "上次保存" : "AI 建议"} {aiScore.score}/{aiScore.maxScore}
                                  {aiScore.comment && ` · ${aiScore.comment}`}
                                </div>
                                {aiScore.evidence && aiScore.evidence.length > 0 && (
                                  <div className="space-y-1 border-l-2 border-line pl-2">
                                    <div className="text-[10px] font-semibold uppercase tracking-wider text-ink-5">
                                      评分依据
                                    </div>
                                    {aiScore.evidence.map((ev, i) => (
                                      <div key={i} className="text-[10.5px] leading-relaxed">
                                        {ev.studentText ? (
                                          <div>
                                            <span className="rounded bg-yellow-50 px-1 text-ink-2">
                                              {evidenceSource(ev)}「{ev.studentText}」
                                            </span>
                                            {ev.unverified && (
                                              <span className="ml-1 text-[9.5px] text-warn">
                                                未通过引用校验
                                              </span>
                                            )}
                                          </div>
                                        ) : (
                                          <div className="italic text-ink-5">未引用原句</div>
                                        )}
                                        {ev.comment && (
                                          <div className="mt-0.5 text-ink-5">{ev.comment}</div>
                                        )}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div>
                  <label className="mb-1.5 block text-[12px] font-semibold uppercase tracking-[0.6px] text-ink-5">
                    教师评语
                  </label>
                  <Textarea
                    value={feedback}
                    onChange={(e) => setFeedback(e.target.value)}
                    rows={4}
                    placeholder="可选：写给学生的评语"
                  />
                </div>

                {error && (
                  <div className="rounded-md border border-danger/40 bg-danger-soft px-3 py-2 text-xs text-danger">
                    {error}
                  </div>
                )}
              </div>

              {gradingNow && (
                <div
                  role="status"
                  data-testid="grading-in-progress"
                  className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-warn-soft px-3 py-2 text-xs text-warn"
                >
                  <span>AI 正在批改这份提交，批完会自动出分；现在不能手动评分，可以先跳过。</span>
                  <Button variant="outline" size="xs" onClick={() => setReloadKey((k) => k + 1)}>
                    刷新状态
                  </Button>
                </div>
              )}
              {notice && !gradingNow && (
                <div role="status" className="border-t border-line bg-info-soft px-3 py-2 text-xs text-info">
                  {notice}
                </div>
              )}

              {/* Footer（窄屏按钮多时换行，不从左边裁掉） */}
              <div className="mt-auto flex flex-wrap items-center justify-end gap-2 border-t border-line bg-paper-alt p-3">
                {lateNote && !gradingNow && (
                  <p role="status" data-testid="late-save-note" className="w-full text-right text-[11.5px] leading-relaxed text-ink-3">
                    保存后得分 <b className="tabular-nums text-ink">{lateNote.score} / {lateNote.maxScore}</b>，
                    {lateNote.keepsPenalty
                      ? `已扣迟交 ${lateNote.ratePercent}%。`
                      : `以你给的${criteria.length > 0 ? "合计" : "总分"}为准，不再扣迟交分。`}
                    {scoreTouched && kept && !lateNote.keepsPenalty && (
                      <button type="button" className="ml-1 text-brand underline underline-offset-2" onClick={restoreScores}>
                        {form?.lateKept ? "改回扣过迟交的" : "改回原来的"} {kept.score}
                      </button>
                    )}
                  </p>
                )}
                {detail.status === "graded" && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setUngradeOpen(true)}
                    disabled={saving || ungrading}
                    className="text-destructive hover:text-destructive"
                  >
                    {ungrading ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <Undo2 className="size-3" />
                    )}
                    撤销批改
                  </Button>
                )}
                {onNext && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => askToLeave("skip")}
                    disabled={saving}
                  >
                    <SkipForward className="size-3" />
                    跳过
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleSave("close")}
                  disabled={saving || gradingNow}
                >
                  {saving ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : (
                    <Save className="size-3" />
                  )}
                  保存
                </Button>
                {onNext && (
                  <Button
                    size="sm"
                    onClick={() => handleSave("next")}
                    disabled={saving || gradingNow}
                  >
                    {saving ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <ChevronRight className="size-3" />
                    )}
                    保存 & 下一份
                  </Button>
                )}
              </div>
            </section>
          </div>
        )}
      </SheetContent>
    </Sheet>

    <AlertDialog open={!!leaving} onOpenChange={(next) => !next && setLeaving(null)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>填的内容还没保存</AlertDialogTitle>
          <AlertDialogDescription>
            {leaving === "skip" ? "现在跳过" : "现在关掉"}，这份改过的分数和评语会丢。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>继续批改</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => leaving && leave(leaving)}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {leaving === "skip" ? "不保存，跳过" : "不保存，关掉"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>

    {/* Unit 5b: 撤销批改 confirm dialog */}
    <AlertDialog
      open={ungradeOpen}
      onOpenChange={(open) => !open && !ungrading && setUngradeOpen(false)}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>撤销批改</AlertDialogTitle>
          <AlertDialogDescription data-testid="ungrade-effect">
            {describeUngradeEffect({ releaseMode, autoReleaseAt, heldBack: !!detail?.releaseSuppressedAt })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={ungrading}>取消</AlertDialogCancel>
          <AlertDialogAction
            onClick={handleUngrade}
            disabled={ungrading}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {ungrading ? (
              <>
                <Loader2 className="size-4 mr-2 animate-spin" />
                撤销中...
              </>
            ) : (
              "确认撤销"
            )}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}

function taskTypeLabel(t?: string): string {
  if (!t) return "";
  if (t === "simulation") return "模拟对话";
  if (t === "quiz") return "测验";
  if (t === "subjective") return "主观题";
  return t;
}

function AnswerPanel({ detail }: { detail: SubmissionDetail }) {
  const t = detail.task.taskType;

  if (t === "simulation") {
    const transcript =
      detail.simulationSubmission?.transcript &&
      Array.isArray(detail.simulationSubmission.transcript)
        ? detail.simulationSubmission.transcript
        : [];
    if (transcript.length === 0) {
      return <EmptyAnswer label="暂无对话记录" />;
    }
    // S2 (P3): 对话轮次 = 学生发言条数（本场景轮次比 timestamp 更具代表性）
    const studentTurns = countStudentTurns(transcript);
    // 学生作答卡：卡片放在对话上方；被引用进卡片的客户原话、看了卡片后的回应在对话里标出来
    const card = parseStoredSpendingCard(detail.simulationSubmission?.studentCard);
    const cardCheck = card ? (card.check ?? checkSpendingCard(card.config, card.answer, transcript)) : null;
    const marks = new Map<number, string[]>();
    if (card && cardCheck) {
      cardCheck.items.forEach((it, i) => {
        if (it.quote.messageIndex) {
          const idx = it.quote.messageIndex - 1;
          marks.set(idx, [...(marks.get(idx) ?? []), `引用到卡片 ${String(i + 1).padStart(2, "0")}`]);
        }
      });
      card.answer.sends.forEach((send, i) => {
        const idx = send.messageId ? transcript.findIndex((m) => m.id === send.messageId) : -1;
        if (idx >= 0) marks.set(idx, [...(marks.get(idx) ?? []), `看了卡片后的回应（第 ${i + 1} 次发送）`]);
      });
    }
    return (
      <div className="space-y-2.5">
        {card && cardCheck && (
          <>
            <CardViewReporter submissionId={detail.id} />
            <SpendingCardReview config={card.config} answer={card.answer} check={cardCheck} studentName={detail.student.name} />
            <h4 className="m-0 pt-1 text-[12px] font-semibold text-ink-4">完整对话</h4>
          </>
        )}
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-ink-5">
          <MessagesSquare className="size-3.5" aria-hidden="true" />
          对话轮次：<b className="tabular-nums text-ink-3">{studentTurns}</b>
        </div>
        {transcript.map((m, i) => {
          const isStudent = m.role === "student";
          const mark = marks.get(i);
          return (
            <div
              key={i}
              className={`flex ${isStudent ? "justify-end" : "justify-start"}`}
            >
              <div
                className={`max-w-[85%] rounded-lg px-3 py-2 text-[12.5px] leading-relaxed ${
                  isStudent
                    ? "bg-brand text-brand-fg"
                    : mark
                      ? "bg-warn-soft text-ink-2 border border-warn/40"
                      : "bg-surface text-ink-2 border border-line"
                }`}
              >
                <div
                  className={`mb-0.5 text-[10.5px] font-medium ${
                    isStudent ? "text-brand-fg/70" : "text-ink-5"
                  }`}
                >
                  {card ? `第 ${i + 1} 句 · ` : ""}
                  {isStudent ? "学生" : "AI 客户"}
                  {mark && <span className="ml-1.5 font-semibold text-warn">{mark.join(" · ")}</span>}
                </div>
                <div className="whitespace-pre-wrap">{m.text}</div>
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  if (t === "quiz") {
    const answers =
      detail.quizSubmission?.answers && Array.isArray(detail.quizSubmission.answers)
        ? detail.quizSubmission.answers
        : [];
    if (answers.length === 0) {
      return <EmptyAnswer label="暂无答题记录" />;
    }
    return (
      <QuizAnswers
        rows={quizAnswerRows(
          detail.task.quizQuestions ?? [],
          answers,
          detail.quizSubmission?.evaluation?.quizBreakdown ?? [],
        )}
      />
    );
  }

  if (t === "subjective") {
    const text = detail.subjectiveSubmission?.textAnswer || "";
    const attachments = detail.subjectiveSubmission?.attachments || [];
    return (
      <div className="space-y-3">
        {detail.task.subjectiveConfig?.prompt && (
          <div className="rounded-md border border-line bg-surface p-3">
            <div className="mb-1 text-[10.5px] font-semibold uppercase tracking-[0.6px] text-ink-5">
              题目
            </div>
            <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink-3">
              {detail.task.subjectiveConfig.prompt}
            </p>
          </div>
        )}
        {text && (
          <div className="rounded-md border border-line bg-surface p-3">
            <div className="mb-1 text-[10.5px] font-semibold uppercase tracking-[0.6px] text-ink-5">
              文本作答
            </div>
            <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-ink-2">
              {text}
            </p>
          </div>
        )}
        {attachments.length > 0 && (
          <div className="rounded-md border border-line bg-surface p-3">
            <div className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.6px] text-ink-5">
              附件（{attachments.length}）
            </div>
            <ul className="space-y-1">
              {attachments.map((a) => (
                <li
                  key={a.id}
                  className="flex items-center gap-2 text-[12px] text-ink-3"
                >
                  <Paperclip className="size-3 text-ink-5" />
                  <a
                    href={fileDownloadUrl(a.filePath)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-brand hover:underline truncate"
                  >
                    {a.fileName}
                  </a>
                  <span className="text-ink-5 tabular-nums shrink-0">
                    {formatBytes(a.fileSize)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {!text && attachments.length === 0 && <EmptyAnswer label="暂无作答" />}
      </div>
    );
  }

  return <EmptyAnswer label="未知任务类型" />;
}

/** 老师打开了一份带作答卡的提交：记一次「老师查看」（算「完整用一次」用）。 */
function CardViewReporter({ submissionId }: { submissionId: string }) {
  useEffect(() => {
    reportUsage("student_card", "teacher_view", { targetType: "Submission", targetId: submissionId });
  }, [submissionId]);
  return null;
}

function EmptyAnswer({ label }: { label: string }) {
  return (
    <div className="rounded-md border border-dashed border-line bg-surface py-8 text-center text-[12px] text-ink-5">
      {label}
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

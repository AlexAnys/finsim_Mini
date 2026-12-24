import { mergeManualEvaluation, withoutFailedGrading } from "@/lib/services/manual-grade";
import { buildLatePenaltyDisplay, type LatePenalty, type LatePenaltyDisplay } from "@/lib/utils/late-penalty";

// 批改抽屉打开时显示什么、保存时发什么。单独成文件是为了能直接测。

export interface GradeEvaluation {
  totalScore?: number;
  maxScore?: number;
  feedback?: string;
  rubricBreakdown?: Array<{
    criterionId: string;
    score: number;
    maxScore: number;
    comment?: string;
    // Unit 9: 评分依据
    evidence?: Array<{ sourceId?: string; role?: string; studentText: string; comment: string; unverified?: boolean }>;
  }>;
  quizBreakdown?: Array<{ questionId?: string; score?: number; maxScore?: number; correct?: boolean }>;
  // S1 (P1): 迟交扣分明细（grading.service 写入；applied=false / 缺失 → 不展示）
  latePenalty?: LatePenalty;
  confidence?: number;
  /** 有值 = AI 没批成，里面的 0 分和说明不是评分建议 */
  failureReason?: string;
  /** 分数是老师改过的，不再是 AI 的建议 */
  gradedByTeacher?: boolean;
}

export interface ScoringCriterion {
  id: string;
  name: string;
  description?: string | null;
  maxPoints: number;
}

interface GradingSource {
  status: string;
  score: number | null;
  maxScore: number | null;
  reviewReason?: string | null;
  task: { taskType: string; scoringCriteria?: ScoringCriterion[]; quizQuestions?: Array<{ points?: number }> };
  simulationSubmission?: { evaluation?: GradeEvaluation | null } | null;
  quizSubmission?: { evaluation?: GradeEvaluation | null } | null;
  subjectiveSubmission?: { evaluation?: GradeEvaluation | null } | null;
}

export interface GradingForm {
  /** 可以当评分参考的评估；AI 没批成、老师也还没评过时为 null */
  evaluation: GradeEvaluation | null;
  /** 空 = 只填一个总分（测验按题目出分，不用评分维度） */
  criteria: ScoringCriterion[];
  scores: Record<string, number>;
  plainScore: number;
  totalMax: number;
  feedback: string;
  /** AI 没批成时给老师看的原因和下一步 */
  failedHint: string;
  /** 已经出分的：老师没动分数就保存时，得分保持这个不变 */
  saved: { score: number; maxScore: number } | null;
  /** 迟交扣过分、还没出分的（等老师复核、撤销过批改）：老师没动分数就保存时，保留这个扣过的分 */
  lateKept: { score: number; maxScore: number } | null;
}

const FAILED_HINT = "AI 没批成这一份，没有评分建议。可以在这里手动评分，或回到列表点「重试」。";
/** 附件读不全的，重试多半还是一样，要直接告诉老师怎么办，不然只会一直点重试 */
const FAILED_ATTACHMENT_HINT = "AI 没批成这一份：学生附件里的字读不全（照片、扫描件、文件打不开、几乎没有字，或文件太长）。请打开附件看过后手动评分；以前能读的，可以过一会儿再重试。";

const sum = (values: Array<number | undefined>) => values.reduce<number>((total, value) => total + (value || 0), 0);

/** 评估里的总分就是扣过迟交的分时，返回扣分明细；AI 没批成的、老师改过分的都没有 */
export function latePenaltyOf(evaluation: Pick<GradeEvaluation, "totalScore" | "latePenalty"> | null): LatePenaltyDisplay | null {
  const late = buildLatePenaltyDisplay(evaluation);
  return late && evaluation?.totalScore === late.adjustedScore ? late : null;
}

export function gradingForm(d: GradingSource): GradingForm {
  const raw = d.simulationSubmission?.evaluation || d.quizSubmission?.evaluation || d.subjectiveSubmission?.evaluation || null;
  const saved = d.status === "graded" && !d.reviewReason && d.score != null && d.maxScore != null
    ? { score: Number(d.score), maxScore: Number(d.maxScore) }
    : null;
  const evaluation = raw?.failureReason === undefined
    ? raw
    : saved ? (mergeManualEvaluation(raw as Record<string, unknown>, saved) as GradeEvaluation) : null;
  const criteria = d.task.taskType === "quiz" ? [] : d.task.scoringCriteria ?? [];
  const late = saved ? null : latePenaltyOf(evaluation);
  const totalMax = sum(criteria.map((c) => c.maxPoints)) || sum((evaluation?.quizBreakdown ?? []).map((q) => q.maxScore))
    || evaluation?.maxScore || Number(d.maxScore) || sum((d.task.quizQuestions ?? []).map((q) => q.points)) || 100;
  return {
    evaluation,
    criteria,
    scores: Object.fromEntries(criteria.map((c) => [c.id, evaluation?.rubricBreakdown?.find((b) => b.criterionId === c.id)?.score ?? 0])),
    plainScore: Number(evaluation?.totalScore ?? d.score ?? 0),
    totalMax,
    feedback: raw ? String(withoutFailedGrading(raw as Record<string, unknown>).feedback ?? "") : "",
    failedHint: raw?.failureReason === "ATTACHMENT_EXTRACTION_INCOMPLETE" ? FAILED_ATTACHMENT_HINT : FAILED_HINT,
    saved,
    // 有评分维度的，满分用 AI 批改时的满分（扣过的分是按它算的）；测验照旧按题目的满分
    lateKept: late ? { score: late.adjustedScore, maxScore: (criteria.length > 0 && evaluation?.maxScore) || totalMax } : null,
  };
}

/** 老师改过分数或评语、还没保存：关掉、跳过、刷新之前要先问 */
export function hasUnsavedGrade(form: GradingForm, input: { scoreTouched: boolean; feedback: string }) {
  return input.scoreTouched || input.feedback.trim() !== form.feedback.trim();
}

/**
 * 老师没动分数：已出分的得分和分维度都不变，只更新评语；还没出分、迟交扣过分的，保留扣过的分（各维度显示的是扣分前的分，
 * 按合计存会把迟交分加回去）。动过分数，或还没出过分又没有迟交扣分：以界面上的合计为准，不再扣迟交分。
 */
export function gradePayload(form: GradingForm, input: { scores: Record<string, number>; total: number; scoreTouched: boolean; feedback: string }) {
  const feedback = input.feedback.trim(); // 清空也要保存，学生才不会继续看到 AI 的评语
  const kept = form.saved ?? form.lateKept;
  // 不带分维度：服务端看到得分就是扣过的分，会把迟交明细和 AI 的分维度得分原样留给学生
  if (kept && !input.scoreTouched) return { ...kept, feedback };
  return {
    score: input.total,
    maxScore: form.totalMax,
    feedback,
    // 学生公布后看到的分维度得分以这里保存的为准；AI 的点评和引用原话由服务端留着
    ...(form.criteria.length > 0 && {
      rubricBreakdown: form.criteria.map((c) => ({ criterionId: c.id, score: input.scores[c.id] ?? 0, maxScore: c.maxPoints, comment: "" })),
    }),
  };
}

/**
 * 迟交扣过分的这一份，现在点保存会存成多少分、迟交分还扣不扣，给老师在保存按钮旁边看。
 * 和迟交无关的返回 null，页面不多说话。算法跟着 gradePayload 和服务端 mergeManualEvaluation 走，不另立一套。
 */
export function lateSaveNote(form: GradingForm, input: { scores: Record<string, number>; total: number; scoreTouched: boolean }) {
  const late = latePenaltyOf(form.evaluation);
  if (!late) return null;
  const payload = gradePayload(form, { ...input, feedback: "" });
  const keepsPenalty = !("rubricBreakdown" in payload) && payload.score === late.adjustedScore;
  // 已出分、得分本来就不是扣过的分（旧数据）又没动：照旧得分不变，上面的提示已经说了
  if (!keepsPenalty && !input.scoreTouched) return null;
  return { score: payload.score, maxScore: payload.maxScore, keepsPenalty, ratePercent: late.ratePercent };
}

"use client";
import { MAX_ATTACHMENTS } from "@/lib/utils/task-attachment-types";
import { resolveDueAt } from "@/lib/utils/task-due";
import { CARD_REVIEW_REMINDER } from "@/components/student-card/student-card-wizard-section";
import { hasUsableRubric } from "@/lib/utils/task-publish-readiness";

import { Check, Clock, Info, Trophy } from "lucide-react";
import { cn } from "@/lib/utils";
import { getPublishPolicy } from "./publish-policy";
import { WizardCard } from "./wizard-card";
import { WizardReviewBlock } from "./wizard-review-block";
import { TASK_TYPE_META, type TaskType } from "./wizard-types";

type QuizQuestionType =
  | "single_choice"
  | "multiple_choice"
  | "true_false"
  | "short_answer";

const QUESTION_TYPE_LABELS: Record<QuizQuestionType, string> = {
  single_choice: "单选题",
  multiple_choice: "多选题",
  true_false: "判断题",
  short_answer: "简答题",
};

interface ScoringCriterion {
  name: string;
  maxPoints: number;
  description: string;
}

interface AllocationItem {
  label: string;
}

interface AllocationSection {
  label: string;
  items: AllocationItem[];
}

interface QuizOption {
  id: string;
  text: string;
}

interface QuizQuestion {
  type: QuizQuestionType;
  stem: string;
  options: QuizOption[];
  correctOptionIds: string[];
  correctAnswer: string;
  points: number;
  explanation: string;
}

interface ReviewProps {
  recipientName: string | null;
  classCount: number;
  dueAt: string;
  cardEnabled: boolean;
  taskType: TaskType;
  taskName: string;
  description: string;
  totalPoints: number;
  timeLimitMinutes: string;
  // sim
  scenario: string;
  openingLine: string;
  requirements: string[];
  scoringCriteria: ScoringCriterion[];
  allocationSections: AllocationSection[];
  // quiz
  quizMode: "fixed" | "adaptive";
  showResult: boolean;
  questions: QuizQuestion[];
  // subjective
  prompt: string;
  allowAttachment: boolean;
  draftSourceLabel?: string;
  // task-publish-gate: 关联草稿的状态/ID — ready（AI 已生成、未批准）时显示软提醒
  draftStatus?: string | null;
  draftId?: string | null;
}

export function WizardStepReview(props: ReviewProps) {
  const {
    taskType,
    taskName,
    description,
    totalPoints,
    timeLimitMinutes,
    draftSourceLabel,
    draftStatus,
    draftId,
  } = props;
  const meta = TASK_TYPE_META[taskType];
  const due = resolveDueAt(props.dueAt);
  const hasValidDue = !Number.isNaN(due.getTime());
  // AI 审稿软提醒：仅 ready 草稿显示，非阻塞、不影响发布。
  const { showReviewReminder } = getPublishPolicy(draftStatus ?? null);

  return (
    <WizardCard
      title="预览并创建"
      subtitle='确认下方信息无误。点击"创建并发布"后立即发布给班级。'
    >
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-lg bg-paper-alt p-4 text-sm text-ink-2">
        <dt className="font-semibold">接收班级</dt>
        <dd className="min-w-0 break-words">
          {props.recipientName ? (
            <>
              <strong>{props.recipientName}</strong>
              {props.classCount > 1 && (
                <p className="mt-1 text-xs text-ink-3">
                  本课共 {props.classCount} 个班，这次只发给这个班；发布后可在任务页再发给一个班。
                </p>
              )}
            </>
          ) : (
            <span role="alert" className="text-danger">没有读到接收班级，请关闭后在课程页检查班级</span>
          )}
        </dd>
        <dt className="font-semibold">截止时间</dt>
        <dd>
          {!hasValidDue ? (
            <span className="text-danger">请回到基本信息检查截止时间</span>
          ) : props.dueAt ? (
            due.toLocaleString("zh-CN", { dateStyle: "long", timeStyle: "short" })
          ) : (
            `未填写，默认两周后（${due.toLocaleDateString("zh-CN", { dateStyle: "long" })}）`
          )}
        </dd>
        <dt className="font-semibold">成绩公布</dt>
        <dd>默认由你手动公布，公布后学生才看得到；之后可在任务页改为自动公布。</dd>
      </dl>
      {taskType === "simulation" && props.cardEnabled && (
        <p className="rounded-lg bg-brand-soft px-4 py-3 text-sm text-ink-2">{CARD_REVIEW_REMINDER}</p>
      )}

      {taskType !== "quiz" && !hasUsableRubric(props.scoringCriteria.filter(c => c.name.trim())) && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          缺少有效评分标准：请至少添加一项名称和正分值后再发布。当前内容仍可保存为草稿。
        </div>
      )}

      {draftSourceLabel && (
        <div className="rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-[11.5px] leading-relaxed text-blue-900">
          {draftSourceLabel}
        </div>
      )}

      {/* task-publish-gate: AI 草稿软提醒（非阻塞 info banner，不拦截发布） */}
      {showReviewReminder && (
        <div className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-3 text-[12px] leading-relaxed text-amber-900">
          <Info className="mt-px size-4 shrink-0 text-amber-500" />
          <div className="flex-1">
            <span className="font-semibold">建议核对 AI 生成的题目</span>
            <span>
              ：本任务由 AI 协助生成，发布前可先核对题目与评分是否准确。你也可以直接创建并发布。
            </span>
            {draftId && (
              <>
                {" "}
                <a
                  href={`/teacher/tasks/drafts/${draftId}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold text-amber-700 underline underline-offset-2 hover:text-amber-800"
                >
                  去审核
                </a>
              </>
            )}
          </div>
        </div>
      )}

      {/* Hero preview card — 深色渐变（类型色） */}
      <div
        className={cn(
          "relative overflow-hidden rounded-xl p-5 text-white",
          meta.bgClass
        )}
      >
        <div className="absolute -right-5 -top-5 size-36 rounded-full bg-white/10" />
        <div className="relative flex items-center gap-2">
          <span className="rounded bg-white/15 px-2 py-0.5 text-[10.5px] font-semibold text-white">
            {meta.label}
          </span>
        </div>
        <div className="relative mt-3 text-[22px] font-semibold tracking-tight">
          {taskName || "未命名任务"}
        </div>
        {description && (
          <div className="relative mt-1.5 max-w-3xl text-[13px] leading-relaxed text-white/85">
            {description}
          </div>
        )}
        <div className="relative mt-4 flex flex-wrap gap-4 text-xs text-white/90">
          <div className="inline-flex items-center gap-1.5">
            <Clock className="size-3" />
            <span>
              时长 <b className="tabular-nums">{timeLimitMinutes || "不限"}</b>
              {timeLimitMinutes && " 分钟"}
            </span>
          </div>
          <div className="inline-flex items-center gap-1.5">
            <Trophy className="size-3" />
            <span>
              总分 <b className="tabular-nums">{totalPoints}</b>
            </span>
          </div>
        </div>
      </div>

      {/* Detail grid */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
        {taskType === "simulation" && (
          <SimReviewBody {...props} />
        )}
        {taskType === "quiz" && (
          <QuizReviewBody {...props} />
        )}
        {taskType === "subjective" && (
          <SubjectiveReviewBody {...props} />
        )}
      </div>

      {props.recipientName && hasValidDue && (
        <div className="flex items-center justify-between gap-3.5 rounded-[10px] border border-brand/25 bg-brand-soft px-3.5 py-3.5">
          <div className="flex items-center gap-3">
            <div className="grid size-9 place-items-center rounded-lg bg-brand text-white">
              <Check className="size-4" />
            </div>
            <div>
              <div className="text-sm font-semibold text-ink">准备就绪</div>
              <p className="m-0 mt-0.5 text-xs text-ink-3">
                点击底部「创建并发布」立即发布给班级，学生即可看到。
              </p>
            </div>
          </div>
        </div>
      )}
    </WizardCard>
  );
}

function SimReviewBody(props: ReviewProps) {
  const { scenario, openingLine, requirements, scoringCriteria, allocationSections } = props;
  const validRequirements = requirements.filter((r) => r.trim());
  const validCriteria = scoringCriteria.filter((c) => c.name.trim());
  const firstSection = allocationSections.find((s) => s.label.trim());
  const validItems = firstSection?.items.filter((i) => i.label.trim()) ?? [];

  return (
    <>
      <WizardReviewBlock title="场景" wide>
        {scenario || "（未填写）"}
      </WizardReviewBlock>
      <WizardReviewBlock title="AI 开场白" mono wide>
        {openingLine || "（未填写）"}
      </WizardReviewBlock>
      {validRequirements.length > 0 && (
        <WizardReviewBlock title={`对话要求 · ${validRequirements.length} 条`}>
          <ul className="m-0 list-none space-y-1 p-0">
            {validRequirements.map((r, i) => (
              <li
                key={i}
                className="flex items-start gap-2 text-xs leading-relaxed"
              >
                <span className="grid size-4 shrink-0 place-items-center rounded-full bg-sim-soft text-[9px] font-bold tabular-nums text-sim">
                  {i + 1}
                </span>
                <span className="text-ink-2">{r}</span>
              </li>
            ))}
          </ul>
        </WizardReviewBlock>
      )}
      {validCriteria.length > 0 && (
        <WizardReviewBlock title={`评分标准 · ${validCriteria.length} 项`}>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {validCriteria.map((c, i) => (
              <li
                key={i}
                className="flex items-baseline justify-between gap-2.5 text-xs"
              >
                <span className="text-ink-2">{c.name}</span>
                <span className="font-semibold tabular-nums text-ink-4">
                  {c.maxPoints} 分
                </span>
              </li>
            ))}
          </ul>
        </WizardReviewBlock>
      )}
      {validItems.length > 0 && firstSection && (
        <WizardReviewBlock
          title={`资产配置 · ${firstSection.label || "分区"} · ${validItems.length} 项`}
          wide
        >
          <div className="flex flex-wrap gap-1.5">
            {validItems.map((item, i) => (
              <span
                key={i}
                className="rounded-md bg-sim-soft px-2.5 py-1 text-[11.5px] font-medium text-sim"
              >
                {item.label}
              </span>
            ))}
          </div>
        </WizardReviewBlock>
      )}
    </>
  );
}

function QuizReviewBody(props: ReviewProps) {
  const { quizMode, timeLimitMinutes, showResult, questions } = props;
  const totalQuestionPoints = questions.reduce(
    (s, q) => s + (q.points || 0),
    0
  );

  return (
    <>
      <WizardReviewBlock title={`题目 · ${questions.length} 题 · 合计 ${totalQuestionPoints} 分`}>
        {questions.length === 0 ? (
          <span className="text-ink-4">（无题目）</span>
        ) : (
          <div className="flex flex-col gap-1.5">
            {questions.map((q, i) => (
              <div
                key={i}
                className="flex items-baseline gap-2 text-xs leading-relaxed"
              >
                <span className="font-semibold tabular-nums text-ink-5">
                  {i + 1}.
                </span>
                <span className="flex-1 truncate text-ink-2">
                  <span className="mr-1 rounded bg-quiz-soft px-1 py-px text-[10px] font-semibold text-quiz">
                    {QUESTION_TYPE_LABELS[q.type]}
                  </span>
                  {q.stem || "（空）"}
                </span>
                <span className="tabular-nums text-ink-4">{q.points}分</span>
              </div>
            ))}
          </div>
        )}
      </WizardReviewBlock>
      <WizardReviewBlock title="设置">
        <div className="flex flex-col gap-1 text-xs text-ink-3">
          <div>
            <span className="text-ink-5">模式：</span>
            <b className="text-ink-2">
              {quizMode === "fixed" ? "固定题目" : "自适应"}
            </b>
          </div>
          <div>
            <span className="text-ink-5">时长：</span>
            <b className="text-ink-2">
              {timeLimitMinutes ? `${timeLimitMinutes} 分钟` : "不限"}
            </b>
          </div>
          <div>
            <span className="text-ink-5">提交后显示答案：</span>
            <b className="text-ink-2">{showResult ? "是" : "否"}</b>
          </div>
        </div>
      </WizardReviewBlock>
    </>
  );
}

function SubjectiveReviewBody(props: ReviewProps) {
  const {
    prompt,
    allowAttachment,
    requirements,
    scoringCriteria,
  } = props;
  const validRequirements = requirements.filter((r) => r.trim());
  const validCriteria = scoringCriteria.filter((c) => c.name.trim());

  return (
    <>
      <WizardReviewBlock title="题干" wide>
        {prompt || "（未填写）"}
      </WizardReviewBlock>
      <WizardReviewBlock title="提交要求">
        <div className="flex flex-col gap-1 text-xs text-ink-3">
          <div>
            <span className="text-ink-5">附件：</span>
            <b className="text-ink-2">
              {allowAttachment ? `最多 ${MAX_ATTACHMENTS} 个` : "不允许"}
            </b>
          </div>
        </div>
      </WizardReviewBlock>
      {validCriteria.length > 0 && (
        <WizardReviewBlock title={`评分标准 · ${validCriteria.length} 项`}>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {validCriteria.map((c, i) => (
              <li
                key={i}
                className="flex items-baseline justify-between gap-2.5 text-xs"
              >
                <span className="text-ink-2">{c.name}</span>
                <span className="font-semibold tabular-nums text-ink-4">
                  {c.maxPoints} 分
                </span>
              </li>
            ))}
          </ul>
        </WizardReviewBlock>
      )}
      {validRequirements.length > 0 && (
        <WizardReviewBlock title={`作答要求 · ${validRequirements.length} 条`} wide>
          <ul className="m-0 list-none space-y-1 p-0">
            {validRequirements.map((r, i) => (
              <li
                key={i}
                className="flex items-start gap-2 text-xs leading-relaxed"
              >
                <span className="grid size-4 shrink-0 place-items-center rounded-full bg-subj-soft text-[9px] font-bold tabular-nums text-subj">
                  {i + 1}
                </span>
                <span className="text-ink-2">{r}</span>
              </li>
            ))}
          </ul>
        </WizardReviewBlock>
      )}
    </>
  );
}

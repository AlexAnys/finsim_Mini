"use client";
import { hasUsableRubric } from "@/lib/utils/task-publish-readiness";
import { TeachingPlanEditor } from "@/components/task-wizard/teaching-plan";
import { cardPlanCheck, rubricPlanCheck, teachingPlanSchema, type TeachingPlan } from "@/lib/learning/plan";

/**
 * PR-COURSE-1+2 · C2 任务向导 Modal
 *
 * 复用既有 4 步向导组件（components/task-wizard/*），由原 /teacher/tasks/new 路由
 * 整合到课程编辑器。本 Modal 不直接持有路由，由父组件控制开闭并传入 onSuccess 回调
 * （父组件用回调把任务直接挂到指定章节小节并发布）。
 *
 * 输入：context = { chapterId, sectionId, slot, classId, courseId }
 * 行为：4 步走完后 POST /api/lms/task-instances/with-task 原子创建任务模板、
 *      挂入课程节点并发布。成功后 onSuccess 触发（父组件 fetchCourse 刷新）。
 */

import { useEffect, useState } from "react";
import {
  Loader2,
  ChevronLeft,
  ChevronRight,
  Check,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { mergeGeneratedQuestions } from "@/lib/utils/quiz-merge";
import { resolveDueAt } from "@/lib/utils/task-due";
import { draftQuestionPoints } from "@/lib/utils/task-points";
import {
  buildQuizQuestionPayload,
  isQuizQuestionComplete,
} from "@/lib/utils/quiz-question-payload";
import { WizardStepper } from "@/components/task-wizard/wizard-stepper";
import { WizardStepType } from "@/components/task-wizard/wizard-step-type";
import { WizardStepBasic } from "@/components/task-wizard/wizard-step-basic";
import { WizardStepSim } from "@/components/task-wizard/wizard-step-sim";
import { isOldDefault } from "@/lib/simulation/client-persona";
import {
  StudentCardWizardSection,
  emptyStudentCardForm,
  restoreStudentCardForm,
  toSpendingCardConfig,
  type StudentCardForm,
} from "@/components/student-card/student-card-wizard-section";
import { useFeature } from "@/lib/hooks/use-feature";
import { WizardStepQuiz } from "@/components/task-wizard/wizard-step-quiz";
import { WizardStepSubjective } from "@/components/task-wizard/wizard-step-subjective";
import { WizardStepReview } from "@/components/task-wizard/wizard-step-review";
import { KnowledgeSourceAssistant } from "@/components/task-wizard/knowledge-source-assistant";
import {
  AIQuizDialog,
  type GeneratedQuestion,
} from "@/components/task-wizard/ai-quiz-dialog";
import {
  TASK_TYPE_META,
  WIZARD_STEPS,
  type TaskType,
} from "@/components/task-wizard/wizard-types";
import { FeatureOpen } from "@/lib/usage/track-client";
import { errorText } from "@/lib/utils/error-text";

// ---------- Types ----------

type QuizQuestionType =
  | "single_choice"
  | "multiple_choice"
  | "true_false"
  | "short_answer";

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

interface FormData {
  /** 新教学模式（试做功能 teaching_mode）；null = 不用 */
  teachingPlan: TeachingPlan | null;
  taskName: string;
  taskType: TaskType;
  description: string;
  totalPoints: number;
  // Simulation
  scenario: string;
  openingLine: string;
  requirements: string[];
  scoringCriteria: ScoringCriterion[];
  allocationSections: AllocationSection[];
  simPersona: string;
  simDialogueStyle: string;
  simConstraints: string;
  // Quiz
  timeLimitMinutes: string;
  quizMode: "fixed" | "adaptive";
  showResult: boolean;
  questions: QuizQuestion[];
  // Subjective
  prompt: string;
  allowAttachment: boolean;
  // Instance
  dueAt: string;
}

interface ContextDraftResponse {
  taskName: string;
  description: string;
  totalPoints?: number;
  timeLimitMinutes?: number | null;
  draftNotes?: string;
  sourceSummary?: Array<{ id: string; fileName: string; conceptTags: string[] }>;
  quiz?: {
    questions: Array<{
      type: QuizQuestionType;
      prompt: string;
      options?: QuizOption[];
      correctOptionIds?: string[];
      correctAnswer?: string;
      points?: number;
      explanation?: string;
    }>;
    quizMode?: "fixed" | "adaptive";
    showResult?: boolean;
  };
  subjective?: {
    prompt: string;
    requirements?: string[];
    referenceAnswer?: string;
    scoringCriteria?: ScoringCriterion[];
  };
  simulation?: {
    scenario: string;
    openingLine: string;
    requirements?: string[];
    scoringCriteria?: ScoringCriterion[];
    allocationSections?: AllocationSection[];
    simPersona: string;
    simDialogueStyle: string;
    simConstraints: string;
  };
}

interface QuestionBankIssue {
  severity: "info" | "warning" | "critical";
  message: string;
  questionIndex?: number;
  sourceRef?: string;
}

interface QuestionBankResponse {
  summary: string;
  issues: QuestionBankIssue[];
  questions: Array<{
    type: QuizQuestionType;
    prompt: string;
    options?: QuizOption[];
    correctOptionIds?: string[];
    correctAnswer?: string;
    points?: number;
    explanation?: string;
    needsReview?: boolean;
    aiSupplemented?: boolean;
    issues?: string[];
  }>;
  sourceSummary?: Array<{ id: string; fileName: string; conceptTags: string[] }>;
}

interface AsyncJobSnapshot {
  id: string;
  type: string;
  status: "queued" | "running" | "succeeded" | "failed" | "canceled" | string;
  progress: number;
  error: string | null;
  result?: unknown;
}

interface InitialTaskBuildDraft {
  id: string;
  taskType: string;
  title: string;
  description: string | null;
  sourceIds?: string[];
  asyncJobId?: string | null;
  status?: string;
  progress?: number;
  error?: string | null;
  asyncJob?: AsyncJobSnapshot | null;
  draftPayload?: unknown;
}

function makeInitialForm(): FormData {
  return {
    teachingPlan: null,
    taskName: "",
    taskType: "simulation",
    description: "",
    totalPoints: 100,
    scenario: "",
    openingLine: "",
    requirements: [""],
    scoringCriteria: [{ name: "", maxPoints: 10, description: "" }],
    allocationSections: [{ label: "", items: [{ label: "" }] }],
    // 老师不写就不存，客户用系统当前的默认（lib/simulation/client-persona.ts）
    simPersona: "",
    simDialogueStyle: "",
    simConstraints: "",
    timeLimitMinutes: "",
    quizMode: "fixed",
    showResult: false,
    questions: [
      {
        type: "single_choice",
        stem: "",
        options: [
          { id: "A", text: "" },
          { id: "B", text: "" },
          { id: "C", text: "" },
          { id: "D", text: "" },
        ],
        correctOptionIds: [],
        correctAnswer: "",
        points: 1,
        explanation: "",
      },
    ],
    prompt: "",
    allowAttachment: false,
    dueAt: "",
  };
}

function collectMissingFields(form: FormData): string[] {
  const missing: string[] = [];
  if (!form.taskName.trim()) missing.push("任务名称");
  if (!form.description.trim()) missing.push("任务描述");

  if (form.taskType === "simulation") {
    if (!form.scenario.trim()) missing.push("模拟场景");
    if (!form.openingLine.trim()) missing.push("客户开场白");
    if (!form.requirements.some((item) => item.trim())) missing.push("对话要求");
    if (!hasUsableRubric(form.scoringCriteria.filter(item => item.name.trim()))) missing.push("评分维度");
  } else if (form.taskType === "quiz") {
    const hasUsableQuestion = form.questions.some((question) => question.stem.trim());
    if (!hasUsableQuestion) missing.push("题目");
    if (
      form.questions.some((question) => {
        return !isQuizQuestionComplete(question);
      })
    ) {
      missing.push("答案与选项");
    }
  } else if (form.taskType === "subjective") {
    if (!form.prompt.trim()) missing.push("主观题题干");
    if (!hasUsableRubric(form.scoringCriteria.filter(item => item.name.trim()))) missing.push("评分标准");
  }

  return Array.from(new Set(missing));
}

// ---------- Component ----------

export interface WizardModalContext {
  courseId: string;
  classId: string;
  chapterId: string;
  sectionId: string;
  slot: "pre" | "in" | "post";
  chapterTitle?: string;
  sectionTitle?: string;
}

interface WizardModalProps {
  open: boolean;
  context: WizardModalContext | null;
  recipientName: string | null;
  classCount: number;
  initialDraft?: InitialTaskBuildDraft | null;
  onClose: () => void;
  onSuccess: () => void;
}

const SLOT_LABEL: Record<"pre" | "in" | "post", string> = {
  pre: "课前",
  in: "课中",
  post: "课后",
};

export function TaskWizardModal({
  open,
  context,
  recipientName,
  classCount,
  initialDraft,
  onClose,
  onSuccess,
}: WizardModalProps) {
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<FormData>(() => makeInitialForm());
  // 学生作答卡（试做功能）：只有开关对这位老师打开时显示
  const studentCardFeature = useFeature("student_card");
  // 新教学模式（试做功能）：只有开关对这位老师打开时显示
  const teachingFeature = useFeature("teaching_mode");
  const [studentCardForm, setStudentCardForm] = useState<StudentCardForm>(emptyStudentCardForm);
  const [submitting, setSubmitting] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [contextGenerating, setContextGenerating] = useState(false);
  const [aiDialogOpen, setAIDialogOpen] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>([]);
  const [teacherBrief, setTeacherBrief] = useState("");
  const [draftSourceLabel, setDraftSourceLabel] = useState("");
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [editingDraftStatus, setEditingDraftStatus] = useState<string | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<AsyncJobSnapshot | null>(null);
  const [questionBankWorking, setQuestionBankWorking] = useState<"import" | "checkOptimize" | null>(null);
  const [questionBankIssues, setQuestionBankIssues] = useState<QuestionBankIssue[]>([]);
  /** 有没有还没存下来的改动：有的话，按 Esc、点外面或点取消都先问一句 */
  const [edited, setEdited] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);

  useEffect(() => {
    if (!open || !initialDraft) return;
    const payload = normalizeInitialDraftPayload(initialDraft.draftPayload);
    setEditingDraftId(initialDraft.id);
    setEditingDraftStatus(initialDraft.status ?? null);
    setActiveJobId(initialDraft.asyncJobId ?? initialDraft.asyncJob?.id ?? null);
    setActiveJob(initialDraft.asyncJob ?? null);
    if (initialDraft.asyncJob?.status === "queued" || initialDraft.asyncJob?.status === "running") {
      setQuestionBankWorking(payload?.questionBankReview?.action === "checkOptimize" ? "checkOptimize" : "import");
    }
    if (payload?.questionBankReview?.issues) {
      setQuestionBankIssues(payload.questionBankReview.issues);
    }
    const restoredCard = restoreStudentCardForm(payload?.studentCard);
    if (restoredCard) setStudentCardForm(restoredCard);
    if (payload?.form) {
      setForm((prev) => ({ ...prev, ...payload.form }));
      setSelectedSourceIds(initialDraft.sourceIds ?? payload.selectedSourceIds ?? []);
      setTeacherBrief(payload.teacherBrief ?? "");
      setDraftSourceLabel(payload.draftSourceLabel ?? "已从任务草稿恢复，请继续审核。");
      const missing = collectMissingFields({ ...makeInitialForm(), ...payload.form });
      setStep(missing.length > 0 ? 1 : 3);
      return;
    }

    setForm((prev) => ({
      ...prev,
      taskName: initialDraft.title === "未命名任务草稿" ? "" : initialDraft.title,
      taskType: initialDraft.taskType as TaskType,
      description: initialDraft.description ?? "",
    }));
    setDraftSourceLabel("已从任务草稿恢复，请继续补全。");
    setStep(1);
  }, [open, initialDraft]);

  useEffect(() => {
    if (!open || !activeJobId || !editingDraftId) return;
    const currentDraftId = editingDraftId;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function pollJob() {
      try {
        const res = await fetch(`/api/async-jobs/${activeJobId}`);
        const json = await res.json();
        if (cancelled) return;
        if (!json.success) {
          timer = setTimeout(pollJob, 2500);
          return;
        }

        const job = json.data as AsyncJobSnapshot;
        setActiveJob(job);
        if (job.status === "queued" || job.status === "running") {
          timer = setTimeout(pollJob, 1800);
          return;
        }

        setQuestionBankWorking(null);
        await refreshCurrentDraft(currentDraftId);
        onSuccess();

        if (job.status === "succeeded") {
          toast.success(job.type === "task_import_parse" ? "题库处理完成，草稿已更新" : "异步任务完成");
        } else if (job.status === "failed") {
          toast.error(job.error || "题库处理失败，可在草稿卡片中重试");
        }
      } catch {
        if (!cancelled) timer = setTimeout(pollJob, 3000);
      }
    }

    pollJob();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [activeJobId, editingDraftId, onSuccess, open]);

  function resetState() {
    setStep(0);
    setForm(makeInitialForm());
    setStudentCardForm(emptyStudentCardForm());
    setErrors({});
    setSubmitting(false);
    setSavingDraft(false);
    setContextGenerating(false);
    setAIDialogOpen(false);
    setSelectedSourceIds([]);
    setTeacherBrief("");
    setDraftSourceLabel("");
    setEditingDraftId(null);
    setEditingDraftStatus(null);
    setActiveJobId(null);
    setActiveJob(null);
    setQuestionBankWorking(null);
    setQuestionBankIssues([]);
    setEdited(false);
    setConfirmClose(false);
  }

  function handleClose() {
    if (submitting || savingDraft) return;
    if (edited) {
      setConfirmClose(true);
      return;
    }
    closeWithoutSaving();
  }

  function closeWithoutSaving() {
    resetState();
    onClose();
  }

  function updateForm<K extends keyof FormData>(key: K, value: FormData[K]) {
    if (form[key] !== value) setEdited(true); // 点一下已经选中的题型不算改过
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function buildDraftPayload(currentForm: FormData = form) {
    return {
      form: currentForm,
      teacherBrief,
      draftSourceLabel,
      selectedSourceIds,
      studentCard: studentCardForm.enabled ? studentCardForm : undefined,
      questionBankReview: questionBankIssues.length > 0
        ? {
            action: questionBankWorking === "checkOptimize" ? "checkOptimize" : "import",
            summary: draftSourceLabel,
            issues: questionBankIssues,
            suggestions: [],
            sourceSummary: [],
            updatedAt: new Date().toISOString(),
          }
        : undefined,
      context: context
        ? {
            chapterTitle: context.chapterTitle,
            sectionTitle: context.sectionTitle,
            slot: context.slot,
          }
        : undefined,
    };
  }

  async function persistDraft(options: {
    status?: "draft" | "queued" | "processing" | "ready" | "failed";
    progress?: number;
    asyncJobId?: string | null;
    error?: string | null;
  } = {}) {
    if (!context) return null;
    const missingFields = collectMissingFields(form);
    const body = {
      courseId: context.courseId,
      chapterId: context.chapterId,
      sectionId: context.sectionId,
      slot: context.slot,
      taskType: form.taskType,
      title: form.taskName.trim() || "未命名任务草稿",
      description: form.description.trim() || undefined,
      status: options.status ?? (missingFields.length > 0 ? "draft" : "ready"),
      progress: options.progress ?? activeJob?.progress ?? 0,
      sourceIds: selectedSourceIds,
      asyncJobId: options.asyncJobId ?? activeJobId ?? null,
      missingFields,
      draftPayload: buildDraftPayload(),
      error: options.error ?? null,
    };

    const targetId = editingDraftId;
    const res = await fetch(
      targetId ? `/api/lms/task-build-drafts/${targetId}` : "/api/lms/task-build-drafts",
      {
        method: targetId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    const json = await res.json();
    if (!json.success) {
      throw new Error(json.error?.message || "保存草稿失败");
    }
    const draft = json.data as InitialTaskBuildDraft;
    setEditingDraftId(draft.id);
    setEdited(false);
    return draft.id;
  }

  async function refreshCurrentDraft(draftId: string) {
    const res = await fetch(`/api/lms/task-build-drafts/${draftId}`);
    const json = await res.json();
    if (!json.success) return;
    const draft = json.data as InitialTaskBuildDraft;
    const payload = normalizeInitialDraftPayload(draft.draftPayload);
    setEditingDraftId(draft.id);
    setEditingDraftStatus(draft.status ?? null);
    setActiveJobId(draft.asyncJobId ?? draft.asyncJob?.id ?? null);
    setActiveJob(draft.asyncJob ?? null);
    setSelectedSourceIds(draft.sourceIds ?? payload?.selectedSourceIds ?? []);
    if (payload?.teacherBrief !== undefined) setTeacherBrief(payload.teacherBrief);
    if (payload?.draftSourceLabel !== undefined) setDraftSourceLabel(payload.draftSourceLabel);
    if (payload?.questionBankReview?.issues) setQuestionBankIssues(payload.questionBankReview.issues);
    const restoredCard = restoreStudentCardForm(payload?.studentCard);
    if (restoredCard) setStudentCardForm(restoredCard);
    if (payload?.form) {
      setForm((prev) => ({ ...prev, ...payload.form }));
    }
  }

  // ---------- Requirements ----------

  function addRequirement() {
    updateForm("requirements", [...form.requirements, ""]);
  }
  function removeRequirement(idx: number) {
    updateForm(
      "requirements",
      form.requirements.filter((_, i) => i !== idx),
    );
  }
  function setRequirement(idx: number, value: string) {
    const next = [...form.requirements];
    next[idx] = value;
    updateForm("requirements", next);
  }

  // ---------- Scoring criteria ----------

  function addCriterion() {
    updateForm("scoringCriteria", [
      ...form.scoringCriteria,
      { name: "", maxPoints: 10, description: "" },
    ]);
  }
  function removeCriterion(idx: number) {
    updateForm(
      "scoringCriteria",
      form.scoringCriteria.filter((_, i) => i !== idx),
    );
  }
  function setCriterion(
    idx: number,
    field: keyof ScoringCriterion,
    value: string | number,
  ) {
    const next = [...form.scoringCriteria];
    next[idx] = { ...next[idx], [field]: value };
    updateForm("scoringCriteria", next);
  }

  // ---------- Allocation sections ----------

  function addAllocationSection() {
    updateForm("allocationSections", [
      ...form.allocationSections,
      { label: "", items: [{ label: "" }] },
    ]);
  }
  function removeAllocationSection(idx: number) {
    updateForm(
      "allocationSections",
      form.allocationSections.filter((_, i) => i !== idx),
    );
  }
  function setAllocationSectionLabel(idx: number, label: string) {
    const next = [...form.allocationSections];
    next[idx] = { ...next[idx], label };
    updateForm("allocationSections", next);
  }
  function addAllocationItem(sectionIdx: number) {
    const next = [...form.allocationSections];
    next[sectionIdx] = {
      ...next[sectionIdx],
      items: [...next[sectionIdx].items, { label: "" }],
    };
    updateForm("allocationSections", next);
  }
  function removeAllocationItem(sectionIdx: number, itemIdx: number) {
    const next = [...form.allocationSections];
    next[sectionIdx] = {
      ...next[sectionIdx],
      items: next[sectionIdx].items.filter((_, i) => i !== itemIdx),
    };
    updateForm("allocationSections", next);
  }
  function setAllocationItem(
    sectionIdx: number,
    itemIdx: number,
    label: string,
  ) {
    const next = [...form.allocationSections];
    next[sectionIdx] = {
      ...next[sectionIdx],
      items: next[sectionIdx].items.map((item, i) =>
        i === itemIdx ? { label } : item,
      ),
    };
    updateForm("allocationSections", next);
  }

  // ---------- Quiz questions ----------

  function addQuestion() {
    updateForm("questions", [
      ...form.questions,
      {
        type: "single_choice",
        stem: "",
        options: [
          { id: "A", text: "" },
          { id: "B", text: "" },
          { id: "C", text: "" },
          { id: "D", text: "" },
        ],
        correctOptionIds: [],
        correctAnswer: "",
        points: 1,
        explanation: "",
      },
    ]);
  }
  function removeQuestion(idx: number) {
    updateForm(
      "questions",
      form.questions.filter((_, i) => i !== idx),
    );
  }
  function setQuestion(idx: number, field: keyof QuizQuestion, value: unknown) {
    const next = [...form.questions];
    next[idx] = { ...next[idx], [field]: value };
    updateForm("questions", next);
  }
  function setQuestionOption(qIdx: number, oIdx: number, text: string) {
    const next = [...form.questions];
    const opts = [...next[qIdx].options];
    opts[oIdx] = { ...opts[oIdx], text };
    next[qIdx] = { ...next[qIdx], options: opts };
    updateForm("questions", next);
  }

  // ---------- AI handlers ----------

  function handleAIQuizAccept(generated: GeneratedQuestion[]) {
    const next = mergeGeneratedQuestions(form.questions, generated);
    updateForm("questions", next);
    toast.success(`已加入 ${generated.length} 道题目`);
  }

  async function handleGenerateFromContext() {
    if (!context) return;
    if (!teacherBrief.trim() && selectedSourceIds.length === 0 && !form.taskName.trim()) {
      toast.error("请先填写教师需求、任务名称，或上传/选择课程素材");
      return;
    }

    setContextGenerating(true);
    try {
      const res = await fetch("/api/ai/task-draft/from-context", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          taskType: form.taskType,
          courseId: context.courseId,
          chapterId: context.chapterId,
          sectionId: context.sectionId,
          taskName: form.taskName,
          description: form.description,
          teacherBrief,
          sourceIds: selectedSourceIds,
        }),
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error?.message || "AI 草稿生成失败");
        return;
      }

      const draft = json.data as ContextDraftResponse;
      applyContextDraft(draft);
      const sourceNames = draft.sourceSummary?.map((source) => source.fileName).join("、");
      setDraftSourceLabel(
        `AI 草稿来源：${sourceNames || "教师需求 / 课程资料"}。${
          draft.draftNotes || "请在创建前复核所有字段。"
        }`,
      );
      if (step < 2) setStep(2);
      toast.success("AI 已生成任务草稿，请继续复核");
    } catch {
      toast.error("AI 草稿生成失败，请重试");
    } finally {
      setContextGenerating(false);
    }
  }

  async function handleQuestionBankAction(action: "import" | "checkOptimize") {
    if (!context) return;
    if (action === "import" && selectedSourceIds.length === 0) {
      toast.error("请先选择要导入的题库素材");
      return;
    }
    if (action === "checkOptimize" && selectedSourceIds.length === 0 && form.questions.length === 0) {
      toast.error("请先选择素材或添加题目后再质检优化");
      return;
    }

    setQuestionBankWorking(action);
    let jobStarted = false;
    try {
      const draftId = await persistDraft({ status: "draft", progress: 0, asyncJobId: null, error: null });
      if (!draftId) {
        toast.error("请先选择课程位置后再处理题库");
        return;
      }

      const res = await fetch("/api/ai/question-bank", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          async: true,
          draftId,
          action,
          courseId: context.courseId,
          chapterId: context.chapterId,
          sectionId: context.sectionId,
          sourceIds: selectedSourceIds,
          teacherBrief,
          questions: form.questions,
        }),
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error?.message || "题库处理失败");
        return;
      }

      const job = json.data?.job as AsyncJobSnapshot | undefined;
      if (job?.id) {
        jobStarted = true;
        setActiveJobId(job.id);
        setActiveJob(job);
        toast.success(action === "import" ? "题库导入已开始，草稿会显示进度" : "素材质检与优化已开始");
        onSuccess();
      }
    } catch {
      toast.error("题库处理失败，请稍后重试");
    } finally {
      if (!jobStarted) setQuestionBankWorking(null);
    }
  }

  function applyContextDraft(draft: ContextDraftResponse) {
    setEdited(true);
    setForm((prev) => {
      const next: FormData = {
        ...prev,
        taskName: draft.taskName || prev.taskName,
        description: draft.description || prev.description,
        totalPoints: draft.totalPoints || prev.totalPoints,
        timeLimitMinutes:
          draft.timeLimitMinutes != null ? String(draft.timeLimitMinutes) : prev.timeLimitMinutes,
      };

      if (prev.taskType === "quiz" && draft.quiz) {
        next.quizMode = draft.quiz.quizMode || prev.quizMode;
        next.showResult = draft.quiz.showResult ?? prev.showResult;
        next.questions = draft.quiz.questions.map(normalizeDraftQuestion);
      }

      if (prev.taskType === "subjective" && draft.subjective) {
        next.prompt = draft.subjective.prompt || prev.prompt;
        next.requirements = normalizeTextList(draft.subjective.requirements, prev.requirements);
        next.scoringCriteria = normalizeCriteria(
          draft.subjective.scoringCriteria,
          prev.scoringCriteria,
        );
      }

      if (prev.taskType === "simulation" && draft.simulation) {
        next.scenario = draft.simulation.scenario || prev.scenario;
        next.openingLine = draft.simulation.openingLine || prev.openingLine;
        next.requirements = normalizeTextList(draft.simulation.requirements, prev.requirements);
        next.scoringCriteria = normalizeCriteria(
          draft.simulation.scoringCriteria,
          prev.scoringCriteria,
        );
        next.allocationSections = normalizeAllocationSections(
          draft.simulation.allocationSections,
          prev.allocationSections,
        );
        next.simPersona = draft.simulation.simPersona || prev.simPersona;
        next.simDialogueStyle = draft.simulation.simDialogueStyle || prev.simDialogueStyle;
        next.simConstraints = draft.simulation.simConstraints || prev.simConstraints;
      }

      return next;
    });
    setErrors({});
  }

  function normalizeDraftQuestion(
    question: NonNullable<ContextDraftResponse["quiz"]>["questions"][number],
  ): QuizQuestion {
    const options =
      question.type === "true_false"
        ? [
            { id: "A", text: "正确" },
            { id: "B", text: "错误" },
          ]
        : question.options?.length
          ? question.options
          : [
              { id: "A", text: "" },
              { id: "B", text: "" },
              { id: "C", text: "" },
              { id: "D", text: "" },
            ];

    return {
      type: question.type,
      stem: question.prompt,
      options,
      correctOptionIds: question.correctOptionIds || [],
      correctAnswer: question.correctAnswer || "",
      points: draftQuestionPoints(question.points),
      explanation: question.explanation || "",
    };
  }

  function normalizeTextList(input: string[] | undefined, fallback: string[]) {
    const values = (input || []).map((item) => item.trim()).filter(Boolean);
    return values.length > 0 ? values : fallback;
  }

  function normalizeCriteria(
    input: ScoringCriterion[] | undefined,
    fallback: ScoringCriterion[],
  ) {
    const values = (input || [])
      .map((item) => ({
        name: item.name?.trim() || "",
        maxPoints: Math.max(1, Number(item.maxPoints || 10)),
        description: item.description?.trim() || "",
      }))
      .filter((item) => item.name);
    return values.length > 0 ? values : fallback;
  }

  function normalizeAllocationSections(
    input: AllocationSection[] | undefined,
    fallback: AllocationSection[],
  ) {
    const values = (input || [])
      .map((section) => ({
        label: section.label?.trim() || "",
        items: (section.items || [])
          .map((item) => ({
            label: item.label?.trim() || "",
          }))
          .filter((item) => item.label),
      }))
      .filter((section) => section.label && section.items.length > 0);
    return values.length > 0 ? values : fallback;
  }

  // ---------- Validation ----------

  function validateStep0(): boolean {
    return true;
  }
  function validateStep1(): boolean {
    const errs: Record<string, string> = {};
    if (!form.taskName.trim()) errs.taskName = "请输入任务名称";
    setErrors(errs);
    return Object.keys(errs).length === 0;
  }
  function validateStep2(): boolean {
    const errs: Record<string, string> = {};
    if (form.taskType === "simulation") {
      if (!form.scenario.trim()) errs.scenario = "请输入场景描述";
      if (!form.openingLine.trim()) errs.openingLine = "请输入开场白";
      const cardError = studentCardFeature ? toSpendingCardConfig(studentCardForm).error : undefined;
      if (cardError) errs.studentCard = cardError;
      if (teachingFeature && form.teachingPlan) {
        const plan = teachingPlanSchema.safeParse(form.teachingPlan);
        const card = studentCardFeature ? toSpendingCardConfig(studentCardForm).config : null;
        if (!plan.success) errs.teachingPlan = plan.error.issues[0]?.message ?? "请核对账本项目和金额";
        else if (card && cardPlanCheck(plan.data, card).error) errs.teachingPlan = cardPlanCheck(plan.data, card).error!;
        else if (rubricPlanCheck(form.scoringCriteria)) errs.teachingPlan = rubricPlanCheck(form.scoringCriteria)!;
      }
    } else if (form.taskType === "quiz") {
      if (form.questions.length === 0) errs.questions = "请至少添加一道题目";
      form.questions.forEach((q, i) => {
        if (!q.stem.trim()) errs[`q_${i}_stem`] = `第 ${i + 1} 题题干不能为空`;
      });
    } else if (form.taskType === "subjective") {
      if (!form.prompt.trim()) errs.prompt = "请输入题目提示";
    }
    setErrors(errs);
    return Object.keys(errs).length === 0;
  }

  // ---------- Submit ----------

  async function handleSaveDraft() {
    if (!context) return;
    setSavingDraft(true);
    try {
      const missingFields = collectMissingFields(form);
      await persistDraft({
        status: missingFields.length > 0 ? "draft" : "ready",
        progress: activeJob?.progress ?? 0,
        asyncJobId: activeJobId,
        error: null,
      });
      toast.success(missingFields.length > 0 ? "草稿已保存，可稍后补全" : "草稿已保存，待审核发布");
      resetState();
      onSuccess();
      onClose();
    } catch (err) {
      toast.error(errorText(err, "网络错误，请稍后重试"));
    } finally {
      setSavingDraft(false);
    }
  }

  async function handleSubmit() {
    if (!context) return;
    if (!recipientName) {
      toast.error("没有读到接收班级，请关闭后在课程页检查班级");
      return;
    }
    if (form.taskType !== "quiz" && !hasUsableRubric(form.scoringCriteria.filter(c => c.name.trim()))) {
      toast.error("请至少添加一项有效评分标准（名称不能为空、分值须大于 0）后再发布；也可以先保存草稿");
      setStep(2);
      return;
    }
    if (form.taskType === "quiz") {
      const incompleteIndex = form.questions.findIndex(
        (question) => !isQuizQuestionComplete(question),
      );
      if (incompleteIndex >= 0) {
        toast.error(`第 ${incompleteIndex + 1} 题缺少有效选项或正确答案，请补全后再发布`);
        setStep(2);
        return;
      }
    }
    // task-publish-gate: AI 审稿是「软提醒」而非 block —— ready 草稿允许直接创建并发布。
    // 提醒由第 4 步 WizardStepReview 的非阻塞 banner 承载（见 reviewReminder）。
    setSubmitting(true);
    try {
      const body: Record<string, unknown> = {
        taskType: form.taskType,
        taskName: form.taskName.trim(),
        requirements: form.description.trim() || undefined,
      };

      if (form.taskType === "simulation") {
        const promptParts = [
          form.simPersona.trim()
            ? `【核心人设】\n${form.simPersona.trim()}`
            : "",
          form.simDialogueStyle.trim()
            ? `【对话风格】\n${form.simDialogueStyle.trim()}`
            : "",
          form.simConstraints.trim()
            ? `【禁止行为】\n${form.simConstraints.trim()}`
            : "",
        ].filter(Boolean);
        // PR-FIX-4 D1: 8 档 mood 协议运行时由 ai.service.chatReply 注入。
        // 单行 systemPrompt 写法与 app/teacher/tasks/[id]/page.tsx 保持一致（pr-fix-4-d1.test.ts 守护）。
        const systemPrompt = promptParts.length > 0
          ? `你是一个金融理财场景中的模拟客户。请按照以下角色设定进行对话：\n\n{scenario}\n\n${promptParts.join("\n\n")}`
          : undefined;

        body.simulationConfig = {
          scenario: form.scenario.trim(),
          openingLine: form.openingLine.trim(),
          dialogueRequirements:
            form.requirements.filter((r) => r.trim()).join("\n") || undefined,
          strictnessLevel: "MODERATE",
          systemPrompt,
          ...(studentCardFeature && toSpendingCardConfig(studentCardForm).config
            ? { studentCard: toSpendingCardConfig(studentCardForm).config }
            : {}),
          ...(teachingFeature && form.teachingPlan ? { teachingPlan: teachingPlanSchema.parse(form.teachingPlan) } : {}),
        };
        const validCriteria = form.scoringCriteria.filter((c) => c.name.trim());
        if (validCriteria.length > 0) {
          body.scoringCriteria = validCriteria.map((c, i) => ({
            name: c.name.trim(),
            description: c.description.trim() || undefined,
            maxPoints: c.maxPoints,
            order: i,
          }));
        }
        const validSections = form.allocationSections.filter((s) =>
          s.label.trim(),
        );
        if (validSections.length > 0) {
          body.allocationSections = validSections.map((s, i) => ({
            label: s.label.trim(),
            order: i,
            items: s.items
              .filter((item) => item.label.trim())
              .map((item, j) => ({
                label: item.label.trim(),
                order: j,
              })),
          }));
        }
      } else if (form.taskType === "quiz") {
        body.quizConfig = {
          mode: form.quizMode,
          timeLimitMinutes: form.timeLimitMinutes
            ? parseInt(form.timeLimitMinutes)
            : undefined,
          showCorrectAnswer: form.showResult,
        };
        body.quizQuestions = form.questions.map(buildQuizQuestionPayload);
      } else if (form.taskType === "subjective") {
        body.subjectiveConfig = {
          prompt: form.prompt.trim(),
          allowTextAnswer: true,
          allowedAttachmentTypes: form.allowAttachment
            ? ["pdf", "docx", "png", "jpg"]
            : [],
          strictnessLevel: "MODERATE",
        };
        const validCriteria = form.scoringCriteria.filter((c) => c.name.trim());
        if (validCriteria.length > 0) {
          body.scoringCriteria = validCriteria.map((c, i) => ({
            name: c.name.trim(),
            description: c.description.trim() || undefined,
            maxPoints: c.maxPoints,
            order: i,
          }));
        }
        if (form.requirements.filter((r) => r.trim()).length > 0) {
          body.requirements = form.requirements
            .filter((r) => r.trim())
            .join("\n");
        }
      }

      const res = await fetch("/api/lms/task-instances/with-task", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          task: body,
          instance: {
            title: form.taskName.trim(),
            description: form.description.trim() || undefined,
            classId: context.classId,
            courseId: context.courseId,
            chapterId: context.chapterId,
            sectionId: context.sectionId,
            slot: context.slot,
            dueAt: resolveDueAt(form.dueAt).toISOString(),
          },
          // PR-15 bug 1 修法：放宽 — 只要 editingDraftId 存在就传，后端会原子 flip
          // (draft/ready/approved) → published + 写 audit。修复 "wizard 发布后 draft 残留" bug。
          // queued/processing/failed 状态不传（异步还在跑 / 失败需先 retry）。
          ...(editingDraftId &&
          editingDraftStatus &&
          ["draft", "ready", "approved"].includes(editingDraftStatus)
            ? { taskBuildDraftId: editingDraftId }
            : {}),
        }),
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(
          `发布失败：${json.error?.message || "请稍后重试"}`,
        );
        return;
      }
      toast.success("任务已创建并发布");

      resetState();
      onSuccess();
      onClose();
    } catch {
      toast.error("网络错误，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  }

  // ---------- Navigation ----------

  function nextStep() {
    if (step === 0 && !validateStep0()) return;
    if (step === 1 && !validateStep1()) return;
    if (step === 2 && !validateStep2()) return;
    setStep((s) => Math.min(s + 1, WIZARD_STEPS.length - 1));
  }
  function prevStep() {
    setStep((s) => Math.max(s - 1, 0));
  }
  function jumpTo(idx: number) {
    if (idx <= step) setStep(idx);
  }

  // ---------- Render ----------

  if (!context) return null;
  const typeMeta = TASK_TYPE_META[form.taskType];
  const slotLabel = SLOT_LABEL[context.slot];

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) handleClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="flex h-[96vh] max-h-[96vh] w-[98vw] max-w-[1480px] flex-col gap-0 overflow-hidden bg-paper p-0 sm:max-w-[1480px]"
      >
        <FeatureOpen feature="task_wizard" />
        {/* Top header */}
        <div className="flex items-end justify-between gap-4 border-b border-line px-6 pt-5 pb-4">
          <div className="min-w-0">
            <div className="mb-1 text-[11.5px] text-ink-5">
              <span className="text-ink-5">课程编辑器</span>
              <span className="mx-1.5 opacity-50">/</span>
              {context.chapterTitle && (
                <>
                  <span className="text-ink-4">{context.chapterTitle}</span>
                  <span className="mx-1.5 opacity-50">/</span>
                </>
              )}
              {context.sectionTitle && (
                <>
                  <span className="text-ink-4">{context.sectionTitle}</span>
                  <span className="mx-1.5 opacity-50">/</span>
                </>
              )}
              <span className="text-ink-3">{slotLabel} · 添加任务</span>
            </div>
            <DialogTitle asChild>
              <h2 className="m-0 text-2xl font-semibold tracking-tight text-ink">
                添加任务
                <span
                  className={cn(
                    "ml-2.5 rounded px-2 py-0.5 align-middle text-xs font-semibold",
                    typeMeta.softClass,
                    typeMeta.textClass,
                  )}
                >
                  {typeMeta.label}
                </span>
              </h2>
            </DialogTitle>
            <DialogDescription className="sr-only">
              通过四步流程选择任务类型、填写基本信息、配置内容并确认发布。
            </DialogDescription>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleClose}
            disabled={submitting || savingDraft}
            aria-label="关闭"
          >
            <X className="size-3.5" />
            取消
          </Button>
        </div>

        {/* 2-column body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-6 overflow-hidden px-6 pt-5 pb-4 md:grid-cols-[220px_1fr]">
          <div className="hidden md:block">
            <WizardStepper
              step={step}
              onJump={jumpTo}
              taskType={form.taskType}
              taskName={form.taskName}
              totalPoints={form.totalPoints}
            />
          </div>
          <div className="flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto pr-1">
            {step === 0 && (
              <WizardStepType
                taskType={form.taskType}
                onChange={(t) => updateForm("taskType", t)}
              />
            )}
            {step === 1 && (
              <>
                <WizardStepBasic
                  taskName={form.taskName}
                  description={form.description}
                  totalPoints={form.totalPoints}
                  timeLimitMinutes={form.timeLimitMinutes}
                  errors={errors}
                  onTaskName={(v) => updateForm("taskName", v)}
                  onDescription={(v) => updateForm("description", v)}
                  onTotalPoints={(v) => updateForm("totalPoints", v)}
                  onTimeLimitMinutes={(v) => updateForm("timeLimitMinutes", v)}
                />
                {/* Inline due-at field — only present in modal flow (instance scoped) */}
                <div className="rounded-xl border border-line bg-surface px-4 py-3.5">
                  <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-ink-5">
                    截止时间
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <input
                      type="datetime-local"
                      value={form.dueAt}
                      onChange={(e) => updateForm("dueAt", e.target.value)}
                      className="rounded-md border border-line bg-paper-alt px-2.5 py-1.5 text-xs text-ink"
                    />
                    <span className="text-[11px] text-ink-5">
                      留空则默认两周后
                    </span>
                  </div>
                </div>
              </>
            )}
            {step === 2 && context && (
              <KnowledgeSourceAssistant
                courseId={context.courseId}
                chapterId={context.chapterId}
                sectionId={context.sectionId}
                taskType={form.taskType}
                selectedSourceIds={selectedSourceIds}
                teacherBrief={teacherBrief}
                generating={contextGenerating}
                questionBankWorking={questionBankWorking}
                selectedQuestionCount={form.questions.length}
                onSelectedSourceIdsChange={(ids) => {
                  setEdited(true);
                  setSelectedSourceIds(ids);
                }}
                onTeacherBriefChange={(next) => {
                  setEdited(true);
                  setTeacherBrief(next);
                }}
                onGenerateDraft={handleGenerateFromContext}
                onImportQuestionBank={
                  form.taskType === "quiz"
                    ? () => handleQuestionBankAction("import")
                    : undefined
                }
                onReviewQuestionBank={
                  form.taskType === "quiz"
                    ? () => handleQuestionBankAction("checkOptimize")
                    : undefined
                }
              />
            )}
            {step === 2 && form.taskType === "simulation" && (
              <WizardStepSim
                scenario={form.scenario}
                openingLine={form.openingLine}
                requirements={form.requirements}
                scoringCriteria={form.scoringCriteria}
                allocationSections={form.allocationSections}
                simPersona={form.simPersona}
                simDialogueStyle={form.simDialogueStyle}
                simConstraints={form.simConstraints}
                totalPoints={form.totalPoints}
                errors={errors}
                onScenario={(v) => updateForm("scenario", v)}
                onOpeningLine={(v) => updateForm("openingLine", v)}
                onRequirementAdd={addRequirement}
                onRequirementRemove={removeRequirement}
                onRequirementChange={setRequirement}
                onCriterionAdd={addCriterion}
                onCriterionRemove={removeCriterion}
                onCriterionChange={setCriterion}
                onAllocSectionAdd={addAllocationSection}
                onAllocSectionRemove={removeAllocationSection}
                onAllocSectionLabel={setAllocationSectionLabel}
                onAllocItemAdd={addAllocationItem}
                onAllocItemRemove={removeAllocationItem}
                onAllocItemChange={setAllocationItem}
                onSimPersona={(v) => updateForm("simPersona", v)}
                onSimDialogueStyle={(v) => updateForm("simDialogueStyle", v)}
                onSimConstraints={(v) => updateForm("simConstraints", v)}
                onGenerateFromContext={handleGenerateFromContext}
                contextGenerating={contextGenerating}
              />
            )}
            {step === 2 && form.taskType === "simulation" && teachingFeature && (
              <TeachingPlanEditor
                value={form.teachingPlan}
                onChange={(p) => updateForm("teachingPlan", p)}
                card={studentCardFeature ? toSpendingCardConfig(studentCardForm).config ?? null : null}
                criteria={form.scoringCriteria}
                error={errors.teachingPlan}
              />
            )}
            {step === 2 && form.taskType === "simulation" && studentCardFeature && (
              <StudentCardWizardSection
                value={studentCardForm}
                onChange={(next) => {
                  setEdited(true);
                  setStudentCardForm(next);
                }}
                error={errors.studentCard}
              />
            )}
            {step === 2 && form.taskType === "quiz" && (
              <WizardStepQuiz
                timeLimitMinutes={form.timeLimitMinutes}
                quizMode={form.quizMode}
                showResult={form.showResult}
                questions={form.questions}
                errors={errors}
                onTimeLimit={(v) => updateForm("timeLimitMinutes", v)}
                onQuizMode={(v) => updateForm("quizMode", v)}
                onShowResult={(v) => updateForm("showResult", v)}
                onQuestionAdd={addQuestion}
                onQuestionRemove={removeQuestion}
                onQuestionChange={setQuestion}
                onQuestionOption={setQuestionOption}
                onOpenAIDialog={() => setAIDialogOpen(true)}
                onGenerateFromContext={handleGenerateFromContext}
                contextGenerating={contextGenerating}
                questionBankWorking={questionBankWorking}
                questionBankIssues={questionBankIssues}
              />
            )}
            {step === 2 && form.taskType === "subjective" && (
              <WizardStepSubjective
                prompt={form.prompt}
                allowAttachment={form.allowAttachment}
                requirements={form.requirements}
                scoringCriteria={form.scoringCriteria}
                aiGenerating={contextGenerating}
                aiButtonLabel="基于素材生成"
                errors={errors}
                onPrompt={(v) => updateForm("prompt", v)}
                onAllowAttachment={(v) => updateForm("allowAttachment", v)}
                onRequirementAdd={addRequirement}
                onRequirementRemove={removeRequirement}
                onRequirementChange={setRequirement}
                onCriterionAdd={addCriterion}
                onCriterionRemove={removeCriterion}
                onCriterionChange={setCriterion}
                onAIGenerate={handleGenerateFromContext}
              />
            )}
            {step === 3 && (
              <WizardStepReview
                recipientName={recipientName}
                classCount={classCount}
                dueAt={form.dueAt}
                cardEnabled={!!studentCardFeature && studentCardForm.enabled}
                taskType={form.taskType}
                taskName={form.taskName}
                description={form.description}
                totalPoints={form.totalPoints}
                timeLimitMinutes={form.timeLimitMinutes}
                scenario={form.scenario}
                openingLine={form.openingLine}
                requirements={form.requirements}
                scoringCriteria={form.scoringCriteria}
                allocationSections={form.allocationSections}
                quizMode={form.quizMode}
                showResult={form.showResult}
                questions={form.questions}
                prompt={form.prompt}
                allowAttachment={form.allowAttachment}
                draftSourceLabel={draftSourceLabel}
                draftStatus={editingDraftStatus}
                draftId={editingDraftId}
              />
            )}

            {/* Footer nav */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-line bg-surface px-4 py-3.5">
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  onClick={prevStep}
                  disabled={step === 0 || submitting || savingDraft}
                >
                  <ChevronLeft className="size-3.5 mr-1" />
                  上一步
                </Button>
                {/* PR-15 bug 2: 显式取消按钮 — 顶部 X 取消可能被滚出，底部 footer 保证常驻可见 */}
                <Button
                  variant="ghost"
                  onClick={handleClose}
                  disabled={submitting || savingDraft}
                  aria-label="取消并退出"
                >
                  <X className="size-3.5 mr-1" />
                  取消
                </Button>
              </div>
              <span className="text-xs text-ink-5 tabular-nums">
                {step + 1} / {WIZARD_STEPS.length} ·{" "}
                {WIZARD_STEPS[step].label}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  onClick={handleSaveDraft}
                  disabled={!context || submitting || savingDraft}
                >
                  {savingDraft ? (
                    <>
                      <Loader2 className="size-4 mr-2 animate-spin" />
                      保存中...
                    </>
                  ) : (
                    "保存草稿"
                  )}
                </Button>
                {step < WIZARD_STEPS.length - 1 ? (
                  <Button onClick={nextStep} disabled={submitting || savingDraft}>
                    下一步
                    <ChevronRight className="size-3.5 ml-1" />
                  </Button>
                ) : (
                  <Button onClick={handleSubmit} disabled={submitting || savingDraft}>
                    {submitting ? (
                      <>
                        <Loader2 className="size-4 mr-2 animate-spin" />
                        创建中...
                      </>
                    ) : (
                      <>
                        <Check className="size-4 mr-1" />
                        创建并发布
                      </>
                    )}
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>

        <AIQuizDialog
          open={aiDialogOpen}
          onClose={() => setAIDialogOpen(false)}
          taskName={form.taskName}
          description={form.description}
          onAccept={handleAIQuizAccept}
        />

        <AlertDialog open={confirmClose} onOpenChange={setConfirmClose}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>填的内容还没保存</AlertDialogTitle>
              <AlertDialogDescription>
                现在关掉，这次填的会丢。想留着以后接着写，先点下面的「保存草稿」。
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>继续编辑</AlertDialogCancel>
              <AlertDialogAction
                onClick={closeWithoutSaving}
                variant="destructive"
              >
                不保存，关掉
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}

/** 以前存的草稿里带着向导预填的默认人设，不是老师写的，恢复时留空 */
function withoutOldPersona(form: Partial<FormData>): Partial<FormData> {
  const next = { ...form };
  for (const key of ["simPersona", "simDialogueStyle", "simConstraints"] as const) {
    if (typeof next[key] === "string" && isOldDefault(next[key])) next[key] = "";
  }
  return next;
}

function normalizeInitialDraftPayload(payload: unknown): {
  form?: Partial<FormData>;
  teacherBrief?: string;
  draftSourceLabel?: string;
  selectedSourceIds?: string[];
  studentCard?: unknown;
  questionBankReview?: {
    action?: "import" | "checkOptimize";
    summary?: string;
    issues?: QuestionBankIssue[];
    suggestions?: QuestionBankResponse["questions"];
    sourceSummary?: QuestionBankResponse["sourceSummary"];
    updatedAt?: string;
  };
} | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const data = payload as Record<string, unknown>;
  const review = data.questionBankReview && typeof data.questionBankReview === "object" && !Array.isArray(data.questionBankReview)
    ? (data.questionBankReview as Record<string, unknown>)
    : null;
  return {
    form:
      data.form && typeof data.form === "object" && !Array.isArray(data.form)
        ? withoutOldPersona(data.form as Partial<FormData>)
        : undefined,
    teacherBrief: typeof data.teacherBrief === "string" ? data.teacherBrief : undefined,
    studentCard: data.studentCard,
    draftSourceLabel:
      typeof data.draftSourceLabel === "string" ? data.draftSourceLabel : undefined,
    selectedSourceIds: Array.isArray(data.selectedSourceIds)
      ? data.selectedSourceIds.filter((id): id is string => typeof id === "string")
      : undefined,
    questionBankReview: review
      ? {
          action: review.action === "checkOptimize" ? "checkOptimize" : "import",
          summary: typeof review.summary === "string" ? review.summary : undefined,
          issues: Array.isArray(review.issues)
            ? review.issues.filter(isQuestionBankIssue)
            : undefined,
          suggestions: Array.isArray(review.suggestions)
            ? (review.suggestions as QuestionBankResponse["questions"])
            : undefined,
          sourceSummary: Array.isArray(review.sourceSummary)
            ? (review.sourceSummary as QuestionBankResponse["sourceSummary"])
            : undefined,
          updatedAt: typeof review.updatedAt === "string" ? review.updatedAt : undefined,
        }
      : undefined,
  };
}

function isQuestionBankIssue(value: unknown): value is QuestionBankIssue {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const issue = value as Record<string, unknown>;
  return (
    (issue.severity === "info" || issue.severity === "warning" || issue.severity === "critical") &&
    typeof issue.message === "string"
  );
}

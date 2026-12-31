"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  ArrowLeft,
  Loader2,
  ChevronRight,
  Pencil,
  Save,
  X,
  Plus,
  MessageSquare,
  HelpCircle,
  FileText,
  ExternalLink,
  Upload,
  Trash2,
  Send,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { toast } from "sonner";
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
import { PublishToClassDialog, type FromClass } from "@/components/task-edit/publish-to-class-dialog";
import { ImportProgressDialog } from "@/components/task-edit/import-progress-dialog";
import {
  editedQuestions,
  normalizeStoredQuizOptions,
  questionForEdit,
  retypeQuestion,
} from "@/lib/utils/quiz-question-payload";
import { classToEdit, editedSystemPrompt, parsePromptSections } from "@/lib/utils/task-edit-payload";
import { attachmentExtensions, toggleAttachmentType } from "@/lib/utils/task-attachment-types";
import { MAX_QUESTION_POINTS } from "@/lib/utils/task-points";
import { LoadError } from "@/components/states/load-error";

interface ScoringCriterion {
  id: string;
  name: string;
  description: string | null;
  maxPoints: number;
  order: number;
}

interface AllocationItem {
  id: string;
  label: string;
  order: number;
}

interface AllocationSection {
  id: string;
  label: string;
  order: number;
  items: AllocationItem[];
}

interface QuizQuestion {
  id: string;
  type: string;
  prompt: string;
  options: Array<{ id: string; text: string }> | null;
  correctOptionIds: string[];
  correctAnswer: string | null;
  points: number;
  difficulty?: number | null;
  explanation: string | null;
  order: number;
}

interface TaskInstance {
  id: string;
  title: string;
  status: string;
  dueAt: string;
  class: { id: string; name: string };
}

interface TaskDetail {
  id: string;
  taskName: string;
  taskType: string;
  requirements: string | null;
  createdAt: string;
  simulationConfig?: {
    scenario: string;
    openingLine: string;
    dialogueRequirements: string | null;
    strictnessLevel: string;
    systemPrompt: string | null;
    studentCard?: unknown;
    teachingPlan?: unknown;
  } | null;
  quizConfig?: {
    mode: string;
    timeLimitMinutes: number | null;
    showCorrectAnswer: boolean;
  } | null;
  subjectiveConfig?: {
    prompt: string;
    allowTextAnswer: boolean;
    allowedAttachmentTypes: string[];
    strictnessLevel: string;
  } | null;
  scoringCriteria: ScoringCriterion[];
  allocationSections: AllocationSection[];
  quizQuestions: QuizQuestion[];
  taskInstances: TaskInstance[];
  /** 发布过几次（草稿不算） */
  _count: { taskInstances: number };
  /** 现在看的、改的是这个班正在用的那一份；没有就是任务本身（从没发布过） */
  classCopy?: TaskInstance & FromClass & { contentVersion: number; contentLocked: boolean };
}

const taskTypeLabels: Record<string, string> = {
  simulation: "模拟对话",
  quiz: "测验",
  subjective: "主观题",
};

const taskTypeIcons: Record<string, React.ComponentType<{ className?: string }>> = {
  simulation: MessageSquare,
  quiz: HelpCircle,
  subjective: FileText,
};

const STRICTNESS_OPTIONS = [
  { value: "LENIENT", label: "宽松" },
  { value: "MODERATE", label: "均衡" },
  { value: "STRICT", label: "严格" },
  { value: "VERY_STRICT", label: "非常严格" },
];

const ATTACHMENT_TYPES = [
  { value: "image", label: "图片" },
  { value: "pdf", label: "PDF" },
  { value: "docx", label: "Word" },
  { value: "xlsx", label: "Excel" },
];

const PROMPT_SECTIONS = [
  { key: "persona", label: "核心人设", placeholder: "描述 AI 客户的性格、背景和态度..." },
  { key: "dialogueStyle", label: "对话风格", placeholder: "描述 AI 客户的说话方式和回复规则..." },
  { key: "constraints", label: "禁止行为", placeholder: "列出 AI 客户不应做的事情..." },
] as const;

const questionTypeLabels: Record<string, string> = {
  single_choice: "单选题",
  multiple_choice: "多选题",
  true_false: "判断题",
  short_answer: "简答题",
};

const statusLabels: Record<string, string> = {
  draft: "草稿",
  published: "已发布",
  closed: "已关闭",
  archived: "已归档",
};

const statusVariant: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  draft: "outline",
  published: "default",
  closed: "secondary",
  archived: "destructive",
};

/** 换一个班就整页重来：编辑到一半、确认框还开着时后退到别的班，不会把这个班的内容存过去 */
export default function TaskDetailPage() {
  const wantedClass = useSearchParams().get("instance");
  return <TaskDetailView key={wantedClass} wantedClass={wantedClass} />;
}

function TaskDetailView({ wantedClass }: { wantedClass: string | null }) {
  const params = useParams();
  const router = useRouter();
  const taskId = params.id as string;

  const [task, setTask] = useState<TaskDetail | null>(null);
  // Unit 5a: 删除任务 confirm dialog
  const [deleteTaskOpen, setDeleteTaskOpen] = useState(false);
  const [deletingTask, setDeletingTask] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  // 有人交过才问一句：几份、要存的内容
  const [confirmSave, setConfirmSave] = useState<{ handedIn: number; body: Record<string, unknown> } | null>(null);
  const importFileRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [importJobId, setImportJobId] = useState<string | null>(null);
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [importDialogOpen, setImportDialogOpen] = useState(false);

  const [sendOpen, setSendOpen] = useState(false);

  // Edit form state
  const [editName, setEditName] = useState("");
  const [editRequirements, setEditRequirements] = useState("");
  const [editScenario, setEditScenario] = useState("");
  const [editOpeningLine, setEditOpeningLine] = useState("");
  const [editPrompt, setEditPrompt] = useState("");
  const [editDialogueRequirements, setEditDialogueRequirements] = useState("");
  const [editPromptSections, setEditPromptSections] = useState(parsePromptSections(null));
  const [editStrictness, setEditStrictness] = useState("MODERATE");
  const [editAllowText, setEditAllowText] = useState(true);
  const [editAttachments, setEditAttachments] = useState<string[]>([]);
  // Unit 4 commit-2: quiz config + questions
  const [editQuizMode, setEditQuizMode] = useState<"fixed" | "adaptive">("fixed");
  const [editQuizTimeLimit, setEditQuizTimeLimit] = useState<string>("");
  const [editQuizShowAnswer, setEditQuizShowAnswer] = useState(false);
  const [editQuestions, setEditQuestions] = useState<QuizQuestion[]>([]);
  // Unit 4 commit-2: scoring criteria
  const [editCriteria, setEditCriteria] = useState<ScoringCriterion[]>([]);
  // Unit 4 commit-3 r2: allocation sections
  const [editAllocations, setEditAllocations] = useState<AllocationSection[]>([]);

  // 编辑框回到已保存的内容：打开页面、保存后、点「取消」都用它
  const resetEditForm = useCallback((data: TaskDetail) => {
    setEditName(data.taskName);
    setEditRequirements(data.requirements || "");
    if (data.simulationConfig) {
      setEditScenario(data.simulationConfig.scenario);
      setEditOpeningLine(data.simulationConfig.openingLine);
      setEditDialogueRequirements(data.simulationConfig.dialogueRequirements || "");
      setEditPromptSections(parsePromptSections(data.simulationConfig.systemPrompt));
    }
    setEditStrictness((data.simulationConfig ?? data.subjectiveConfig)?.strictnessLevel || "MODERATE");
    if (data.subjectiveConfig) {
      setEditPrompt(data.subjectiveConfig.prompt);
      setEditAllowText(data.subjectiveConfig.allowTextAnswer);
      setEditAttachments(attachmentExtensions(data.subjectiveConfig.allowedAttachmentTypes));
    }
    if (data.quizConfig) {
      setEditQuizMode(data.quizConfig.mode === "adaptive" ? "adaptive" : "fixed");
      setEditQuizTimeLimit(data.quizConfig.timeLimitMinutes != null ? String(data.quizConfig.timeLimitMinutes) : "");
      setEditQuizShowAnswer(!!data.quizConfig.showCorrectAnswer);
    }
    const byOrder = <T extends { order: number }>(rows: T[] | undefined) =>
      [...(rows ?? [])].sort((a, b) => a.order - b.order).map((row) => ({ ...row }));
    setEditQuestions(byOrder(data.quizQuestions).map(questionForEdit));
    setEditCriteria(byOrder(data.scoringCriteria));
    setEditAllocations(byOrder(data.allocationSections).map((sec) => ({ ...sec, items: byOrder(sec.items) })));
  }, []);

  const fetchTask = useCallback(async () => {
    try {
      const res = await fetch(`/api/tasks/${taskId}`);
      const json = await res.json();
      if (!json.success) {
        setError(json.error?.message || "加载失败");
        return;
      }
      const { taskInstances, _count } = json.data as TaskDetail;
      let content = json.data;
      const shown = classToEdit(taskInstances, wantedClass, _count.taskInstances > 0);
      let classCopy: TaskDetail["classCopy"];
      if (shown) {
        const own = await (await fetch(`/api/lms/task-instances/${shown.id}`)).json();
        if (!own.success) {
          setError(own.error?.message || "加载失败");
          return;
        }
        // 很早发布的班级没有自己的一份：按任务本身填好，第一次保存就存下来
        if (own.data.taskSnapshot || _count.taskInstances > 0) {
          content = own.data.taskSnapshot ?? own.data.task;
          classCopy = own.data;
        }
      }
      const taskData = {
        ...content,
        taskName: json.data.taskName,
        taskInstances,
        _count,
        classCopy,
        scoringCriteria: content.scoringCriteria ?? [],
        allocationSections: content.allocationSections ?? [],
        quizQuestions: (content.quizQuestions ?? []).map((q: QuizQuestion) => ({
          ...q,
          options: normalizeStoredQuizOptions(q.options),
        })),
      } as TaskDetail;
      setTask(taskData);
      resetEditForm(taskData);
    } catch {
      setError("网络错误，请稍后重试");
    } finally {
      setLoading(false);
    }
  }, [taskId, wantedClass, resetEditForm]);

  useEffect(() => {
    fetchTask();
  }, [fetchTask]);

  function buildPatchBody(): Record<string, unknown> | null {
    if (!task?.classCopy && !editName.trim()) {
      toast.error("任务名称不能为空");
      return null;
    }
    // 改班级那一份时任务名、资产配置不能改，不发
    const body: Record<string, unknown> = {
      ...(task?.classCopy ? { taskType: task.taskType, contentVersion: task.classCopy.contentVersion } : { taskName: editName.trim() }),
      requirements: editRequirements.trim() || null,
    };

    if (task?.taskType === "simulation" && task.simulationConfig) {
      body.simulationConfig = {
        scenario: editScenario.trim(),
        openingLine: editOpeningLine.trim(),
        dialogueRequirements: editDialogueRequirements.trim() || null,
        strictnessLevel: editStrictness,
        systemPrompt: editedSystemPrompt(task.simulationConfig.systemPrompt, editPromptSections),
      };
    }
    if (task?.taskType === "subjective" && task.subjectiveConfig) {
      body.subjectiveConfig = {
        prompt: editPrompt.trim(),
        allowTextAnswer: editAllowText,
        allowedAttachmentTypes: editAttachments,
        strictnessLevel: editStrictness,
      };
    }
    // Unit 4 commit-2: quiz config + questions
    if (task?.taskType === "quiz" && task.quizConfig) {
      const timeLimitNum = parseInt(editQuizTimeLimit.trim() || "0", 10);
      body.quizConfig = {
        ...(!task.classCopy && { mode: editQuizMode, showCorrectAnswer: editQuizShowAnswer }),
        timeLimitMinutes: timeLimitNum > 0 ? timeLimitNum : null,
      };
      const { problem, payload } = editedQuestions(editQuestions, task.quizQuestions);
      if (problem) {
        toast.error(problem);
        return null;
      }
      body.quizQuestions = payload;
    }
    // Unit 4 commit-2: scoring criteria
    if (editCriteria.length > 0 || (task?.scoringCriteria.length ?? 0) > 0) {
      body.scoringCriteria = editCriteria.map((c, idx) => ({
        id: c.id,
        name: c.name.trim(),
        description: c.description?.trim() || null,
        maxPoints: c.maxPoints,
        order: idx,
      }));
    }
    // Unit 4 commit-3 r2: allocation sections (仅 simulation 任务在 wizard 创建时填）
    if (!task?.classCopy && (editAllocations.length > 0 || (task?.allocationSections.length ?? 0) > 0)) {
      body.allocationSections = editAllocations.map((sec, idx) => ({
        label: sec.label.trim(),
        order: idx,
        items: sec.items.map((it, iidx) => ({
          label: it.label.trim(),
          order: iidx,
        })),
      }));
    }
    return body;
  }

  async function handleSave() {
    const body = buildPatchBody();
    if (!body) return;
    const classCopy = task?.classCopy;
    if (!classCopy) return save(body);
    setSaving(true);
    try {
      // 交了几份按点「保存」这一刻的算：页面开着的时候可能又有人交了
      const json = await (await fetch(`/api/lms/task-instances/${classCopy.id}`)).json();
      if (!json.success) toast.error(json.error?.message || "保存失败");
      else if (json.data._count.submissions > 0) setConfirmSave({ handedIn: json.data._count.submissions, body });
      else await save(body);
    } catch {
      toast.error("网络错误，请稍后重试");
    } finally {
      setSaving(false);
    }
  }

  async function save(body: Record<string, unknown>) {
    setConfirmSave(null);
    setSaving(true);
    try {
      const url = task?.classCopy ? `/api/lms/task-instances/${task.classCopy.id}/snapshot` : `/api/tasks/${taskId}`;
      const res = await fetch(url, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error?.message || "保存失败");
        return;
      }
      toast.success("保存成功");
      setEditing(false);
      setLoading(true);
      fetchTask();
    } catch {
      toast.error("网络错误，请稍后重试");
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmedDeleteTask() {
    setDeletingTask(true);
    try {
      const res = await fetch(`/api/tasks/${taskId}`, { method: "DELETE" });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error?.message || "删除失败");
        return;
      }
      toast.success("任务已删除");
      router.push("/teacher/tasks");
    } catch {
      toast.error("网络错误，请稍后重试");
    } finally {
      setDeletingTask(false);
      setDeleteTaskOpen(false);
    }
  }

  async function handleImportPDF(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";

    // Open dialog immediately with "uploading" state
    setImportFileName(file.name);
    setImportJobId(null);
    setImportDialogOpen(true);
    setImporting(true);

    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("taskId", taskId);

      const res = await fetch("/api/import-jobs", {
        method: "POST",
        body: formData,
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error?.message || "上传失败");
        setImportDialogOpen(false);
        setImporting(false);
        return;
      }

      // Hand off to dialog — it will poll status until completion / failure
      setImportJobId(json.data.id);
    } catch {
      toast.error("上传失败，请重试");
      setImportDialogOpen(false);
      setImporting(false);
    }
  }

  function handleImportComplete(totalQuestions: number) {
    toast.success(`成功导入 ${totalQuestions} 道题目`);
    fetchTask();
  }

  function handleImportClose() {
    setImportDialogOpen(false);
    setImportJobId(null);
    setImportFileName(null);
    setImporting(false);
  }

  function handleImportRetry() {
    setImportDialogOpen(false);
    setImportJobId(null);
    setImportFileName(null);
    setImporting(false);
    // Re-open file picker
    setTimeout(() => importFileRef.current?.click(), 50);
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
        <span className="ml-2 text-muted-foreground">加载中...</span>
      </div>
    );
  }

  if (error) {
    return (
      <LoadError message={error} back={{ href: "/teacher/tasks", label: "回到任务" }} />
    );
  }

  if (!task) return null;

  const Icon = taskTypeIcons[task.taskType] || FileText;
  const published = task._count.taskInstances > 0;
  const { classCopy } = task;
  /** 改的是任务本身（从没发布过）：什么都能改，能从 PDF 导题 */
  const wholeTask = !published && !classCopy;
  const canEdit = wholeTask || (!!classCopy && !classCopy.contentLocked);
  /** 同一个班发过两次的，用截止日期分清 */
  const classLabel = (ti: TaskInstance) => {
    const notes = [
      task.taskInstances.filter((other) => other.class.id === ti.class.id).length > 1 && `${new Date(ti.dueAt).toLocaleDateString("zh-CN")} 截止`,
      ti.status !== "published" && statusLabels[ti.status],
    ].filter(Boolean);
    return ti.class.name + (notes.length > 0 ? `（${notes.join("，")}）` : "");
  };

  const strictness = (saved: string) => (
    <div className="space-y-1">
      <Label className="text-muted-foreground">评分严格度</Label>
      {editing ? (
        <Select value={editStrictness} onValueChange={setEditStrictness}>
          <SelectTrigger aria-label="评分严格度" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STRICTNESS_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <p className="text-sm">{STRICTNESS_OPTIONS.find((o) => o.value === saved)?.label ?? "均衡"}</p>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      {/* 从班级页点「编辑任务」进来的：一点就回那个班级页。改到一半先不给，免得没保存的丢了 */}
      {!editing && task.taskInstances.some((ti) => ti.id === wantedClass) && (
        <Button asChild variant="outline" size="sm">
          <Link href={`/teacher/instances/${wantedClass}`}>
            <ArrowLeft className="mr-1 size-4" />
            返回班级页
          </Link>
        </Button>
      )}

      {/* Breadcrumb */}
      <div className="flex items-center gap-1 text-sm text-muted-foreground">
        <Link href="/teacher/tasks" className="touch-target inline-flex shrink-0 items-center hover:text-foreground">
          任务管理
        </Link>
        <ChevronRight className="size-4" />
        <span className="text-foreground wrap-anywhere">{task.taskName}</span>
      </div>

      {/* Header：手机上按钮换到下一行，不把整页撑宽（审计 2-6） */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-4">
          <div className="flex size-12 shrink-0 items-center justify-center rounded-lg bg-info-soft text-info">
            <Icon className="size-6" />
          </div>
          <div className="min-w-0 wrap-anywhere">
            {editing && wholeTask ? (
              <Input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="text-xl font-bold h-auto py-1"
              />
            ) : (
              <h1 className="text-2xl font-bold">{task.taskName}</h1>
            )}
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <Badge variant="secondary">
                {taskTypeLabels[task.taskType] || task.taskType}
              </Badge>
              <span className="text-sm text-muted-foreground">
                创建于 {new Date(task.createdAt).toLocaleDateString("zh-CN")}
              </span>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {editing ? (
            <>
              <Button
                variant="outline"
                onClick={() => {
                  setEditing(false);
                  resetEditForm(task);
                }}
              >
                <X className="size-4 mr-1" />
                取消
              </Button>
              <Button onClick={handleSave} disabled={saving}>
                {saving ? (
                  <Loader2 className="size-4 mr-2 animate-spin" />
                ) : (
                  <Save className="size-4 mr-1" />
                )}
                保存
              </Button>
            </>
          ) : (
            <>
              {canEdit && (
                <Button variant="outline" onClick={() => setEditing(true)}>
                  <Pencil className="size-4 mr-1" />
                  编辑
                </Button>
              )}
              {classCopy && published && (
                <Button variant="outline" onClick={() => setSendOpen(true)}>
                  <Send className="size-4 mr-1" />
                  再发给一个班
                </Button>
              )}
              {task.taskInstances.length === 0 && !published ? (
                <Button
                  variant="outline"
                  onClick={() => setDeleteTaskOpen(true)}
                  className="text-destructive hover:text-destructive"
                >
                  <Trash2 className="size-4 mr-1" />
                  删除任务
                </Button>
              ) : (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex">
                      <Button
                        variant="outline"
                        disabled
                        className="text-destructive opacity-50"
                      >
                        <Trash2 className="size-4 mr-1" />
                        删除任务
                      </Button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    该任务已发布到班级，请先在「已发布的任务」里删除后再删任务
                  </TooltipContent>
                </Tooltip>
              )}
            </>
          )}
        </div>
      </div>

      {classCopy && (
        <div className="space-y-1.5 rounded-md bg-paper-alt p-3 text-sm text-ink-3">
          <p>
            {canEdit ? "这里看到的、改的，都是" : "这里看到的是"}
            <strong className="text-ink">「{classLabel(classCopy)}」</strong>
            {canEdit && classCopy.status === "published" ? "正在用的内容，保存以后学生打开就是新的。" : "自己的内容。"}
          </p>
          {!editing && task.taskInstances.length > 1 && (
            <p>
              每个班各用各的，{canEdit && "改这个班不影响别的班。"}换一个班：
              {task.taskInstances.filter((ti) => ti.id !== classCopy.id).map((ti) => (
                <Link key={ti.id} href={`/teacher/tasks/${taskId}?instance=${ti.id}`} className="mr-3 text-brand underline">
                  {classLabel(ti)}
                </Link>
              ))}
            </p>
          )}
          <p>
            {!canEdit && "这个班有 9 月 9 日以前交的作业，改内容会影响它们的回看和重批，所以不能改了。要改请新建一个任务。"}
            {canEdit && task.taskType === "quiz" && "模式和「显示答案」发布以后不能改，也不能从 PDF 导入题目；可以手动加题、删题。"}
            {canEdit && task.simulationConfig &&
              `${["资产配置", task.simulationConfig.studentCard && "学生作答卡", task.simulationConfig.teachingPlan && "新教学模式"].filter(Boolean).join("、")}发布以后不能改。`}
            学生看到的标题和截止时间在
            <Link href={`/teacher/instances/${classCopy.id}`} className="touch-target inline-flex items-center text-brand underline">班级页</Link>
            改。
          </p>
        </div>
      )}
      {!canEdit && !classCopy && (
        <p className="rounded-md bg-paper-alt p-3 text-sm text-ink-3">这个任务发布到了别的老师的课程，你在这里只能看。</p>
      )}

      {/* Description / Requirements */}
      {(task.requirements || editing) && (
        <Card>
          <CardHeader>
            <CardTitle>任务描述</CardTitle>
          </CardHeader>
          <CardContent>
            {editing ? (
              <Textarea
                value={editRequirements}
                onChange={(e) => setEditRequirements(e.target.value)}
                placeholder="任务描述..."
                rows={3}
              />
            ) : (
              <p className="text-sm whitespace-pre-wrap">{task.requirements}</p>
            )}
          </CardContent>
        </Card>
      )}

      {/* Simulation Config */}
      {task.taskType === "simulation" && task.simulationConfig && (
        <Card>
          <CardHeader>
            <CardTitle>模拟对话配置</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1">
              <Label className="text-muted-foreground">角色扮演场景</Label>
              {editing ? (
                <Textarea
                  aria-label="角色扮演场景"
                  value={editScenario}
                  onChange={(e) => setEditScenario(e.target.value)}
                  rows={4}
                />
              ) : (
                <p className="text-sm whitespace-pre-wrap">
                  {task.simulationConfig.scenario}
                </p>
              )}
            </div>
            <div className="space-y-1">
              <Label className="text-muted-foreground">AI 开场白</Label>
              {editing ? (
                <Input
                  aria-label="AI 开场白"
                  value={editOpeningLine}
                  onChange={(e) => setEditOpeningLine(e.target.value)}
                />
              ) : (
                <p className="text-sm">{task.simulationConfig.openingLine}</p>
              )}
            </div>
            {(task.simulationConfig.dialogueRequirements || editing) && (
              <div className="space-y-1">
                <Label className="text-muted-foreground">对话要求</Label>
                {editing ? (
                  <Textarea
                    aria-label="对话要求"
                    value={editDialogueRequirements}
                    onChange={(e) => setEditDialogueRequirements(e.target.value)}
                    rows={3}
                  />
                ) : (
                  <p className="text-sm whitespace-pre-wrap">
                    {task.simulationConfig.dialogueRequirements}
                  </p>
                )}
              </div>
            )}
            {strictness(task.simulationConfig.strictnessLevel)}

            <Separator />
            <p className="text-xs text-muted-foreground">
              以下提示词控制 AI 客户的行为方式。{!editing && canEdit && "点击「编辑」可修改。"}
            </p>

            {PROMPT_SECTIONS.map(({ key, label, placeholder }) => (
              <div key={key} className="space-y-1">
                <Label className="text-muted-foreground">{label}</Label>
                {editing ? (
                  <Textarea
                    aria-label={label}
                    value={editPromptSections[key]}
                    onChange={(e) => setEditPromptSections((prev) => ({ ...prev, [key]: e.target.value }))}
                    placeholder={placeholder}
                    rows={4}
                  />
                ) : (
                  <p className="text-sm whitespace-pre-wrap text-muted-foreground">
                    {parsePromptSections(task.simulationConfig!.systemPrompt)[key] || "（使用默认值）"}
                  </p>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Quiz Config */}
      {task.taskType === "quiz" && task.quizConfig && (
        <Card>
          <CardHeader>
            <CardTitle>测验配置</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {editing ? (
              <div className="grid gap-4 sm:grid-cols-3 text-sm">
                <div className="space-y-1">
                  <Label className="text-muted-foreground">模式</Label>
                  <Select
                    disabled={!!classCopy}
                    value={editQuizMode}
                    onValueChange={(v: "fixed" | "adaptive") => setEditQuizMode(v)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="fixed">固定题目</SelectItem>
                      <SelectItem value="adaptive">自适应</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-muted-foreground">时间限制（分钟，0 不限）</Label>
                  <Input
                    type="number"
                    min={0}
                    value={editQuizTimeLimit}
                    onChange={(e) => setEditQuizTimeLimit(e.target.value)}
                    placeholder="0"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-muted-foreground">显示答案</Label>
                  <div className="flex h-9 items-center gap-2">
                    <Switch
                      disabled={!!classCopy}
                      checked={editQuizShowAnswer}
                      onCheckedChange={setEditQuizShowAnswer}
                    />
                    <span className="text-xs text-muted-foreground">
                      {editQuizShowAnswer ? "是" : "否"}
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-3 text-sm">
                <div>
                  <span className="text-muted-foreground">模式: </span>
                  {task.quizConfig.mode === "fixed" ? "固定题目" : "自适应"}
                </div>
                <div>
                  <span className="text-muted-foreground">时间限制: </span>
                  {task.quizConfig.timeLimitMinutes
                    ? `${task.quizConfig.timeLimitMinutes} 分钟`
                    : "不限时"}
                </div>
                <div>
                  <span className="text-muted-foreground">显示答案: </span>
                  {task.quizConfig.showCorrectAnswer ? "是" : "否"}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Subjective Config */}
      {task.taskType === "subjective" && task.subjectiveConfig && (
        <Card>
          <CardHeader>
            <CardTitle>主观题配置</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1">
              <Label className="text-muted-foreground">题目提示</Label>
              {editing ? (
                <Textarea
                  aria-label="题目提示"
                  value={editPrompt}
                  onChange={(e) => setEditPrompt(e.target.value)}
                  rows={4}
                />
              ) : (
                <p className="text-sm whitespace-pre-wrap">
                  {task.subjectiveConfig.prompt}
                </p>
              )}
            </div>
            <div className="grid gap-4 sm:grid-cols-2 text-sm">
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">允许文本回答: </span>
                {editing && <Switch aria-label="允许文本回答" checked={editAllowText} onCheckedChange={setEditAllowText} />}
                {(editing ? editAllowText : task.subjectiveConfig.allowTextAnswer) ? "是" : "否"}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">附件类型: </span>
                {editing
                  ? ATTACHMENT_TYPES.map((type) => {
                      const active = attachmentExtensions([type.value]).some((ext) => editAttachments.includes(ext));
                      return (
                        <Button
                          key={type.value}
                          type="button"
                          size="sm"
                          variant={active ? "default" : "outline"}
                          aria-pressed={active}
                          onClick={() => setEditAttachments((types) => toggleAttachmentType(types, type.value))}
                        >
                          {type.label}
                        </Button>
                      );
                    })
                  : (task.subjectiveConfig.allowedAttachmentTypes ?? []).join(", ") || "不允许附件"}
              </div>
            </div>
            {strictness(task.subjectiveConfig.strictnessLevel)}
          </CardContent>
        </Card>
      )}

      {/* Scoring Criteria */}
      {(task.scoringCriteria.length > 0 || editing) && (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle>评分标准</CardTitle>
              {editing && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setEditCriteria((arr) => [
                      ...arr,
                      {
                        id: `new-${Date.now()}`,
                        name: "",
                        description: "",
                        maxPoints: 10,
                        order: arr.length,
                      },
                    ])
                  }
                >
                  <Plus className="size-3 mr-1" />
                  添加标准
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent>
            {editing ? (
              <div className="space-y-3">
                {editCriteria.length === 0 ? (
                  <p className="text-sm text-muted-foreground">暂无评分标准，点「添加标准」开始。</p>
                ) : (
                  editCriteria.map((c, idx) => (
                    <div key={c.id} className="rounded-lg border p-3 space-y-2">
                      <div className="flex items-center gap-2">
                        <Input
                          placeholder="标准名称"
                          value={c.name}
                          onChange={(e) =>
                            setEditCriteria((arr) =>
                              arr.map((it, i) =>
                                i === idx ? { ...it, name: e.target.value } : it,
                              ),
                            )
                          }
                        />
                        <Input
                          type="number"
                          min={1}
                          className="w-24"
                          value={c.maxPoints}
                          onChange={(e) =>
                            setEditCriteria((arr) =>
                              arr.map((it, i) =>
                                i === idx
                                  ? { ...it, maxPoints: parseInt(e.target.value, 10) || 0 }
                                  : it,
                              ),
                            )
                          }
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setEditCriteria((arr) => arr.filter((_, i) => i !== idx))
                          }
                          className="text-destructive hover:text-destructive"
                        >
                          <X className="size-3" />
                        </Button>
                      </div>
                      <Textarea
                        placeholder="描述（可选）"
                        rows={2}
                        value={c.description ?? ""}
                        onChange={(e) =>
                          setEditCriteria((arr) =>
                            arr.map((it, i) =>
                              i === idx ? { ...it, description: e.target.value } : it,
                            ),
                          )
                        }
                      />
                    </div>
                  ))
                )}
                <p className="text-sm text-muted-foreground">
                  总分: {editCriteria.reduce((s, c) => s + (c.maxPoints || 0), 0)} 分
                </p>
              </div>
            ) : (
              <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>名称</TableHead>
                      <TableHead>最高分</TableHead>
                      <TableHead>描述</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {task.scoringCriteria
                      .sort((a, b) => a.order - b.order)
                      .map((c) => (
                        <TableRow key={c.id}>
                          <TableCell className="min-w-20 font-medium whitespace-normal wrap-anywhere">{c.name}</TableCell>
                          <TableCell>{c.maxPoints}</TableCell>
                          <TableCell className="whitespace-normal wrap-anywhere text-muted-foreground">
                            {c.description || "-"}
                          </TableCell>
                        </TableRow>
                      ))}
                  </TableBody>
                </Table>
                <p className="mt-2 text-sm text-muted-foreground">
                  总分:{" "}
                  {task.scoringCriteria.reduce((sum, c) => sum + c.maxPoints, 0)} 分
                </p>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {/* Allocation Sections */}
      {(task.allocationSections.length > 0 ||
        (editing && wholeTask && task.taskType === "simulation")) && (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle>资产配置</CardTitle>
              {editing && wholeTask && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setEditAllocations((arr) => [
                      ...arr,
                      {
                        id: `new-sec-${Date.now()}`,
                        label: "",
                        order: arr.length,
                        items: [],
                      },
                    ])
                  }
                >
                  <Plus className="size-3 mr-1" />
                  添加分区
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {editing && wholeTask ? (
              editAllocations.length === 0 ? (
                <p className="text-sm text-muted-foreground">暂无资产配置分区，点「添加分区」开始。</p>
              ) : (
                editAllocations.map((sec, secIdx) => (
                  <div key={sec.id} className="rounded-lg border p-3 space-y-2">
                    <div className="flex items-center gap-2">
                      <Input
                        placeholder="分区名称（如：资产配置方案 / 资金安排）"
                        value={sec.label}
                        onChange={(e) =>
                          setEditAllocations((arr) =>
                            arr.map((it, i) =>
                              i === secIdx ? { ...it, label: e.target.value } : it,
                            ),
                          )
                        }
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setEditAllocations((arr) =>
                            arr.filter((_, i) => i !== secIdx),
                          )
                        }
                        className="text-destructive hover:text-destructive"
                      >
                        <X className="size-3" />
                      </Button>
                    </div>
                    <div className="space-y-1 pl-2">
                      {sec.items.length === 0 && (
                        <p className="text-xs text-muted-foreground">该分区暂无条目。</p>
                      )}
                      {sec.items.map((item, itIdx) => (
                        <div key={item.id} className="flex items-center gap-2">
                          <Input
                            placeholder={`条目 ${itIdx + 1}`}
                            value={item.label}
                            onChange={(e) =>
                              setEditAllocations((arr) =>
                                arr.map((s, i) => {
                                  if (i !== secIdx) return s;
                                  return {
                                    ...s,
                                    items: s.items.map((it, j) =>
                                      j === itIdx ? { ...it, label: e.target.value } : it,
                                    ),
                                  };
                                }),
                              )
                            }
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              setEditAllocations((arr) =>
                                arr.map((s, i) => {
                                  if (i !== secIdx) return s;
                                  return {
                                    ...s,
                                    items: s.items.filter((_, j) => j !== itIdx),
                                  };
                                }),
                              )
                            }
                            className="text-destructive hover:text-destructive"
                          >
                            <X className="size-3" />
                          </Button>
                        </div>
                      ))}
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setEditAllocations((arr) =>
                            arr.map((s, i) => {
                              if (i !== secIdx) return s;
                              return {
                                ...s,
                                items: [
                                  ...s.items,
                                  {
                                    id: `new-item-${Date.now()}`,
                                    label: "",
                                    order: s.items.length,
                                  },
                                ],
                              };
                            }),
                          )
                        }
                      >
                        <Plus className="size-3 mr-1" />
                        添加条目
                      </Button>
                    </div>
                  </div>
                ))
              )
            ) : (
              task.allocationSections
                .sort((a, b) => a.order - b.order)
                .map((section) => (
                  <div key={section.id} className="rounded-lg border p-3">
                    <p className="text-sm font-medium">{section.label}</p>
                    <div className="mt-1 flex flex-wrap gap-2">
                      {section.items
                        .sort((a, b) => a.order - b.order)
                        .map((item) => (
                          <Badge key={item.id} variant="outline">
                            {item.label}
                          </Badge>
                        ))}
                    </div>
                  </div>
                ))
            )}
          </CardContent>
        </Card>
      )}

      {/* Quiz Questions */}
      {task.taskType === "quiz" && (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle>
                题目列表（{editing ? editQuestions.length : task.quizQuestions.length} 题）
              </CardTitle>
              <div className="flex items-center gap-2">
                {editing && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setEditQuestions((arr) => [
                        ...arr,
                        {
                          id: `new-${Date.now()}`,
                          type: "single_choice",
                          prompt: "",
                          options: [
                            { id: "A", text: "" },
                            { id: "B", text: "" },
                            { id: "C", text: "" },
                            { id: "D", text: "" },
                          ],
                          correctOptionIds: [],
                          correctAnswer: null,
                          points: 1,
                          explanation: null,
                          order: arr.length,
                        },
                      ])
                    }
                  >
                    <Plus className="size-3 mr-1" />
                    添加题目
                  </Button>
                )}
                {wholeTask && (
                  <>
                    <input
                      ref={importFileRef}
                      type="file"
                      className="hidden"
                      accept=".pdf"
                      onChange={handleImportPDF}
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => importFileRef.current?.click()}
                      disabled={importing}
                    >
                      {importing ? (
                        <Loader2 className="size-3 mr-1 animate-spin" />
                      ) : (
                        <Upload className="size-3 mr-1" />
                      )}
                      从 PDF 导入题目
                    </Button>
                  </>
                )}
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {editing ? (
              editQuestions.length === 0 ? (
                <p className="text-sm text-muted-foreground">暂无题目，点「添加题目」{wholeTask && "或「从 PDF 导入题目」"}开始。</p>
              ) : (
                editQuestions.map((q, i) => (
                  <div key={q.id} className="rounded-lg border p-3 space-y-2">
                    <div className="flex items-center gap-2">
                      <Select
                        value={q.type}
                        onValueChange={(v) =>
                          setEditQuestions((arr) =>
                            arr.map((it, idx) => (idx === i ? retypeQuestion(it, v) : it)),
                          )
                        }
                      >
                        <SelectTrigger className="w-32">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="single_choice">单选题</SelectItem>
                          <SelectItem value="multiple_choice">多选题</SelectItem>
                          <SelectItem value="true_false">判断题</SelectItem>
                          <SelectItem value="short_answer">简答题</SelectItem>
                        </SelectContent>
                      </Select>
                      <Input
                        type="number"
                        min={1}
                        max={MAX_QUESTION_POINTS}
                        className="w-20"
                        value={q.points}
                        onChange={(e) =>
                          setEditQuestions((arr) =>
                            arr.map((it, idx) =>
                              idx === i
                                ? { ...it, points: parseInt(e.target.value, 10) || 1 }
                                : it,
                            ),
                          )
                        }
                      />
                      <span className="text-xs text-muted-foreground">分</span>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setEditQuestions((arr) => arr.filter((_, idx) => idx !== i))
                        }
                        className="ml-auto text-destructive hover:text-destructive"
                      >
                        <X className="size-3" />
                      </Button>
                    </div>
                    <Textarea
                      placeholder={`第 ${i + 1} 题题干`}
                      value={q.prompt}
                      onChange={(e) =>
                        setEditQuestions((arr) =>
                          arr.map((it, idx) =>
                            idx === i ? { ...it, prompt: e.target.value } : it,
                          ),
                        )
                      }
                      rows={2}
                    />
                    {(q.type === "single_choice" ||
                      q.type === "multiple_choice" ||
                      q.type === "true_false") && (
                      <div className="space-y-1 pl-4">
                        {(q.options ?? []).map((opt, oIdx) => {
                          const isCorrect = q.correctOptionIds.includes(opt.id);
                          return (
                            <div key={`${opt.id}-${oIdx}`} className="flex items-center gap-2">
                              <input
                                type={q.type === "multiple_choice" ? "checkbox" : "radio"}
                                name={`q-${q.id}-correct`}
                                checked={isCorrect}
                                onChange={(e) =>
                                  setEditQuestions((arr) =>
                                    arr.map((it, idx) => {
                                      if (idx !== i) return it;
                                      const next = q.type === "multiple_choice"
                                        ? e.target.checked
                                          ? [...it.correctOptionIds, opt.id]
                                          : it.correctOptionIds.filter((x) => x !== opt.id)
                                        : [opt.id];
                                      return { ...it, correctOptionIds: next };
                                    }),
                                  )
                                }
                              />
                              <span className="text-sm font-medium w-6">{opt.id}.</span>
                              <Input
                                value={opt.text}
                                onChange={(e) =>
                                  setEditQuestions((arr) =>
                                    arr.map((it, idx) => {
                                      if (idx !== i) return it;
                                      const options = (it.options ?? []).map((o, j) =>
                                        j === oIdx ? { ...o, text: e.target.value } : o,
                                      );
                                      return { ...it, options };
                                    }),
                                  )
                                }
                                placeholder={`选项 ${opt.id}`}
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {q.type === "short_answer" && (
                      <Textarea
                        placeholder="参考答案"
                        value={q.correctAnswer ?? ""}
                        onChange={(e) =>
                          setEditQuestions((arr) =>
                            arr.map((it, idx) =>
                              idx === i ? { ...it, correctAnswer: e.target.value } : it,
                            ),
                          )
                        }
                        rows={2}
                      />
                    )}
                    <Textarea
                      placeholder="解析（可选）"
                      value={q.explanation ?? ""}
                      onChange={(e) =>
                        setEditQuestions((arr) =>
                          arr.map((it, idx) =>
                            idx === i ? { ...it, explanation: e.target.value } : it,
                          ),
                        )
                      }
                      rows={2}
                    />
                  </div>
                ))
              )
            ) : (
              task.quizQuestions
                .sort((a, b) => a.order - b.order)
                .map((q, i) => (
                  <div key={q.id} className="rounded-lg border p-3 space-y-2">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline">
                        {questionTypeLabels[q.type] || q.type}
                      </Badge>
                      <span className="text-sm text-muted-foreground">
                        {q.points} 分
                      </span>
                    </div>
                    <p className="text-sm font-medium">
                      {i + 1}. {q.prompt}
                    </p>
                    {q.options && Array.isArray(q.options) && (
                      <div className="pl-4 space-y-1">
                        {q.options.map((opt, optionIndex) => (
                          <p
                            key={`${opt.id}-${optionIndex}`}
                            className={`text-sm ${
                              q.correctOptionIds.includes(opt.id)
                                ? "text-green-600 font-medium"
                                : "text-muted-foreground"
                            }`}
                          >
                            {opt.id}. {opt.text}
                            {q.correctOptionIds.includes(opt.id) && " (正确)"}
                          </p>
                        ))}
                      </div>
                    )}
                    {q.correctAnswer && (
                      <p className="text-sm text-green-600">
                        参考答案: {q.correctAnswer}
                      </p>
                    )}
                    {q.explanation && (
                      <p className="text-xs text-muted-foreground">
                        解析: {q.explanation}
                      </p>
                    )}
                  </div>
                ))
            )}
          </CardContent>
        </Card>
      )}

      <Separator />

      {/* Task Instances */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>已发布到班级</CardTitle>
            <Button variant="outline" size="sm" asChild>
              <Link href="/teacher/tasks?tab=published">
                <Plus className="size-3 mr-1" />
                查看全部已发布的任务
              </Link>
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {task.taskInstances.length === 0 ? (
            <p className="text-sm text-muted-foreground">{published ? "发布到的都是别的老师的班级" : "还没有发布到班级"}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>标题</TableHead>
                  <TableHead>班级</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>截止日期</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {task.taskInstances.map((ti) => (
                  <TableRow key={ti.id}>
                    <TableCell className="min-w-28 font-medium whitespace-normal wrap-anywhere">{ti.title}</TableCell>
                    <TableCell className="min-w-24 whitespace-normal wrap-anywhere">{ti.class.name}</TableCell>
                    <TableCell>
                      <Badge variant={statusVariant[ti.status] || "outline"}>
                        {statusLabels[ti.status] || ti.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-muted-foreground">
                      {new Date(ti.dueAt).toLocaleDateString("zh-CN")}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button variant="ghost" size="sm" asChild>
                        <Link href={`/teacher/instances/${ti.id}`}>
                          <ExternalLink className="size-3 mr-1" />
                          查看
                        </Link>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {sendOpen && classCopy && (
        <PublishToClassDialog
          taskId={taskId}
          taskType={task.taskType}
          from={classCopy}
          fromLabel={classLabel(classCopy)}
          sentTo={task.taskInstances.map((ti) => ti.class.id)}
          onClose={() => setSendOpen(false)}
          onSent={(id) => router.push(`/teacher/tasks/${taskId}?instance=${id}`)}
        />
      )}

      {/* PDF 导入进度对话框 */}
      <ImportProgressDialog
        open={importDialogOpen}
        onClose={handleImportClose}
        jobId={importJobId}
        fileName={importFileName}
        onComplete={handleImportComplete}
        onRetry={handleImportRetry}
      />

      <AlertDialog open={confirmSave !== null} onOpenChange={(open) => !open && setConfirmSave(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>保存这次修改？</AlertDialogTitle>
            <AlertDialogDescription>
              已经有 {confirmSave?.handedIn} 份交了，它们的题和分都不变。正在做的学生会先看到新的，再交。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirmSave && void save(confirmSave.body)}>保存</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Unit 5a: 删除任务 confirm dialog */}
      <AlertDialog
        open={deleteTaskOpen}
        onOpenChange={(open) => !open && !deletingTask && setDeleteTaskOpen(false)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除任务模板</AlertDialogTitle>
            <AlertDialogDescription>
              确认删除「{task.taskName}」？此操作不可恢复。已发布到班级的任务需先在「已发布的任务」里删除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingTask}>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmedDeleteTask}
              disabled={deletingTask}
              variant="destructive"
            >
              {deletingTask ? (
                <>
                  <Loader2 className="size-4 mr-2 animate-spin" />
                  删除中...
                </>
              ) : (
                "确认删除"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

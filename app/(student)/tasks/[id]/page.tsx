"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import Link from "next/link";
import {
  Loader2,
  AlertCircle,
  ChevronRight,
  MessageSquare,
  HelpCircle,
  FileText,
  Clock,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { QuizRunner } from "@/components/quiz/quiz-runner";
import { resolveTaskForRunner } from "@/lib/utils/task-snapshot";
import { QuizAdaptiveRunner } from "@/components/quiz/quiz-adaptive-runner";
import { SubjectiveRunner } from "@/components/subjective/subjective-runner";
import { NotFoundState, ForbiddenState } from "@/components/states";
import { useFeatureOpen } from "@/lib/usage/track-client";
import { HandedInNotice, type HandIns } from "@/components/student/handed-in-notice";
import { shouldShowHandedIn } from "@/lib/utils/student-task-action";
import { forgetAcceptedSubmission } from "@/lib/utils/submission-request";

interface ScoringCriterion {
  id: string;
  name: string;
  maxPoints: number;
  description?: string;
  order: number;
}

interface AllocationSection {
  id: string;
  label: string;
  items: Array<{ id: string; label: string; order: number }>;
}

interface QuizQuestion {
  id: string;
  type: string;
  prompt: string;
  options: Array<{ id: string; text: string }> | null;
  points: number;
  explanation: string | null;
  order: number;
}

interface TaskInstanceDetail {
  id: string;
  title: string;
  description: string | null;
  taskType: string;
  status: string;
  dueAt: string;
  slot: string | null;
  attemptsAllowed: number | null;
  taskSnapshot: unknown;
  contentVersion?: number;
  /** 只有学生自己打开时才有 */
  handIns?: HandIns;
  task: {
    id: string;
    taskName: string;
    taskType: string;
    requirements: string | null;
    simulationConfig: {
      scenario: string;
      openingLine: string;
      evaluatorPersona: string | null;
      strictnessLevel: string;
      studyBuddyContext: string | null;
    } | null;
    quizConfig: {
      timeLimitMinutes: number | null;
      mode: string;
      showCorrectAnswer: boolean;
      maxQuestions: number | null;
    } | null;
    subjectiveConfig: {
      prompt: string;
      allowTextAnswer: boolean;
      allowedAttachmentTypes: string[];
      evaluatorPersona: string | null;
      strictnessLevel: string;
      referenceAnswer: string | null;
    } | null;
    scoringCriteria: ScoringCriterion[];
    allocationSections: AllocationSection[];
    quizQuestions: QuizQuestion[];
  };
  class: {
    id: string;
    name: string;
  };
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

function getUnavailableReason(task: TaskInstanceDetail["task"]) {
  if (task.taskType === "quiz") {
    return "该测验尚未完成题目或测验配置，暂时不能作答。";
  }
  if (task.taskType === "subjective") {
    return "该主观题尚未完成题干配置，暂时不能作答。";
  }
  if (task.taskType === "simulation") {
    return "该模拟任务尚未完成场景配置，暂时不能进入。";
  }
  return "该任务尚未完成配置，暂时不能作答。";
}

function renderRunner(
  instance: TaskInstanceDetail,
  task: TaskInstanceDetail["task"],
  isPreview: boolean,
  userId: string,
) {

  // Simulation tasks are handled by the full-page /sim/[id] route
  // The redirect happens in the useEffect below
  if (task.taskType === "simulation") {
    return null;
  }

  if (task.taskType === "quiz" && task.quizConfig) {
    // Unit 8: adaptive 模式走专用 runner（动态拉题 + 末尾雷达图）
    if (task.quizConfig.mode === "adaptive") {
      return (
        <QuizAdaptiveRunner
          taskId={task.id}
          taskInstanceId={instance.id}
        taskVersion={instance.contentVersion}
          userId={userId}
          taskName={instance.title || task.taskName}
          taskSubtitle="测验 · 自适应"
          isPreview={isPreview}
        />
      );
    }
    return (
      <QuizRunner
        taskId={task.id}
        taskInstanceId={instance.id}
        taskVersion={instance.contentVersion}
        userId={userId}
        taskName={instance.title || task.taskName}
        taskSubtitle={`测验 · 考试模式`}
        isPreview={isPreview}
        taskConfig={{
          timeLimit: task.quizConfig.timeLimitMinutes,
          mode: "exam",
          shuffleQuestions: false,
          showResult: task.quizConfig.showCorrectAnswer,
          questions: task.quizQuestions
            .sort((a, b) => a.order - b.order)
            .map((q) => ({
              id: q.id,
              type: q.type as "single_choice" | "multiple_choice" | "true_false" | "short_answer",
              stem: q.prompt,
              options: Array.isArray(q.options)
                ? q.options.map(
                    (
                      o: { id?: string; text?: string; label?: string; content?: string },
                      idx: number,
                    ) => ({
                      // 兼容两种 DB shape：runner 内部用 {label, content}；Wizard 写入有时是 {id, text}
                      // 历史数据两种都存在，且 id/label 偶尔为空，统一用 A/B/C/D 兜底
                      label:
                        (o.label ?? o.id ?? "").trim() || String.fromCharCode(65 + idx),
                      content: (o.content ?? o.text ?? "").toString(),
                    }),
                  )
                : null,
              points: q.points,
              explanation: q.explanation,
            })),
        }}
      />
    );
  }

  if (task.taskType === "subjective" && task.subjectiveConfig) {
    return (
      <SubjectiveRunner
        taskId={task.id}
        taskInstanceId={instance.id}
        taskVersion={instance.contentVersion}
        userId={userId}
        taskName={instance.title || task.taskName}
        taskSubtitle="主观题"
        isPreview={isPreview}
        taskConfig={{
          prompt: task.subjectiveConfig.prompt,
          allowTextAnswer: task.subjectiveConfig.allowTextAnswer,
          wordLimit: null,
          allowAttachment: task.subjectiveConfig.allowedAttachmentTypes.length > 0,
          allowedTypes: task.subjectiveConfig.allowedAttachmentTypes,
          maxAttachments: 5,
          scoringCriteria: task.scoringCriteria.map((c) => ({
            id: c.id,
            label: c.name,
            maxScore: c.maxPoints,
            description: c.description,
          })),
          requirements: task.requirements
            ? task.requirements.split("\n").filter(Boolean)
            : undefined,
          rubricVisible: true,
        }}
      />
    );
  }

  return (
    <Card>
      <CardContent className="flex flex-col items-center justify-center gap-4 py-16 text-center">
        <AlertCircle className="size-8 text-amber-600" />
        <div className="space-y-2">
          <p className="text-base font-semibold text-foreground">任务暂不可用</p>
          <p className="max-w-md text-sm text-muted-foreground">
            {getUnavailableReason(task)}教师准备好后就能打开，请稍后再来看。
          </p>
        </div>
        <Link
          href="/dashboard"
          className="inline-flex h-9 items-center justify-center rounded-md border border-input bg-background px-4 text-sm font-medium shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground"
        >
          返回学生首页
        </Link>
      </CardContent>
    </Card>
  );
}

export default function StudentTaskPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: session, status: sessionStatus } = useSession();
  const taskInstanceId = params.id as string;
  const isPreview = searchParams.get("preview") === "true";
  const redo = searchParams.get("redo");
  const userId = session?.user?.id;
  const sessionReady = sessionStatus !== "loading";

  const [instance, setInstance] = useState<TaskInstanceDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code: string | null; message: string } | null>(null);
  // 功能目录：测验、主观题在这个页面作答，加载出题目后各记一次「打开」（预览不记学生功能）
  const taskType = instance?.task.taskType;
  const handedIn = !isPreview && instance?.handIns && shouldShowHandedIn(instance, redo) ? instance.handIns : null;
  useFeatureOpen(handedIn ? false : taskType === "quiz" ? "quiz" : taskType === "subjective" ? "subjective" : false);

  useEffect(() => {
    if (!sessionReady) return;
    async function fetchTask() {
      try {
        const res = await fetch(`/api/lms/task-instances/${taskInstanceId}`);
        const json = await res.json();
        if (!json.success) {
          setError({
            code: json.error?.code ?? null,
            message: json.error?.message || "加载失败",
          });
          return;
        }

        const data = json.data as TaskInstanceDetail;

        // Redirect simulation tasks to full-page experience
        if (data.task.taskType === "simulation") {
          router.replace(`/sim/${data.id}${isPreview ? "?preview=true" : redo ? `?redo=${encodeURIComponent(redo)}` : ""}`);
          return;
        }

        // 要赶在作答页读草稿之前
        if (userId && !isPreview) forgetAcceptedSubmission(userId, data.id, data.handIns?.latestRequestId);
        setInstance(data);
      } catch {
        setError({ code: "NETWORK_ERROR", message: "网络错误，请稍后重试" });
      } finally {
        setLoading(false);
      }
    }
    fetchTask();
  }, [taskInstanceId, router, isPreview, redo, sessionReady, userId]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
        <span className="ml-2 text-muted-foreground">加载中...</span>
      </div>
    );
  }

  if (error) {
    // Unit 3: 区分 3 种 Forbidden case 给具体文案
    if (error.code === "TASK_INSTANCE_DRAFT_NOT_VISIBLE") {
      return (
        <ForbiddenState
          title="任务尚未开放"
          description="教师还没有发布这个任务，等教师发布后再来作答。"
          primaryAction={{ label: "返回作业列表", href: "/tasks" }}
          secondaryAction={{ label: "查看课程", href: "/courses" }}
          fullPage={false}
        />
      );
    }
    if (error.code === "TASK_INSTANCE_CLOSED_NO_SUBMISSION") {
      return (
        <ForbiddenState
          title="任务已结束"
          description="这个任务已经关闭，且你之前没有提交过作答。"
          primaryAction={{ label: "返回作业列表", href: "/tasks" }}
          secondaryAction={{ label: "查看课程", href: "/courses" }}
          fullPage={false}
        />
      );
    }
    if (error.code === "FORBIDDEN") {
      return (
        <ForbiddenState
          title="这个任务没有对你开放"
          description="你可以返回作业列表，查看发给你的任务。"
          primaryAction={{ label: "返回作业列表", href: "/tasks" }}
          secondaryAction={{ label: "查看课程", href: "/courses" }}
          fullPage={false}
        />
      );
    }
    return (
      <NotFoundState
        title="任务不存在"
        description={error.message || "你访问的任务不存在或已被删除。"}
        primaryAction={{ label: "返回作业列表", href: "/tasks" }}
        secondaryAction={{ label: "查看课程", href: "/courses" }}
        fullPage={false}
      />
    );
  }

  if (!instance) return null;

  // Unit 17: 学生 runner 数据优先读 instance.taskSnapshot（publish 时刻冻结的快照）。
  // 教师改 task 模板后，已发布的 instance 不应让学生看到新题。
  const { task: resolvedTask, fromSnapshot } = resolveTaskForRunner(instance);
  void fromSnapshot; // reserved for Phase 4+ UI hint "本任务版本：发布时锁定"

  if (handedIn) {
    return (
      <HandedInNotice instance={instance} taskName={instance.title || instance.task.taskName} taskType={instance.task.taskType} handIns={handedIn} />
    );
  }

  const Icon = taskTypeIcons[resolvedTask.taskType] || FileText;
  const isOverdue = new Date() > new Date(instance.dueAt);

  return (
    <div className="space-y-6">
      {/* Breadcrumb */}
      <div className="flex items-center gap-1 text-sm text-muted-foreground">
        <Link href="/dashboard" className="hover:text-foreground">
          仪表盘
        </Link>
        <ChevronRight className="size-4" />
        <span className="text-foreground">{instance.title || resolvedTask.taskName}</span>
      </div>

      {/* Unit 3: 已关闭实例 - 只读提示横幅 */}
      {instance.status === "closed" && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <div className="font-medium">任务已结束 · 只读模式</div>
          <div className="mt-1 text-amber-700">
            这个任务已关闭，不能再提交新的作答。你可以在此回看题目，或前往
            <Link href="/grades" className="ml-1 font-medium underline hover:text-amber-900">
              「我的成绩」
            </Link>
            查看你之前的提交与评分。
          </div>
        </div>
      )}

      {/* Task Header */}
      <Card>
        <CardHeader>
          <div className="flex items-start gap-4">
            <div className="flex size-12 items-center justify-center rounded-lg bg-blue-100 text-blue-600">
              <Icon className="size-6" />
            </div>
            <div className="flex-1">
              <CardTitle className="text-xl">
                {instance.title || resolvedTask.taskName}
              </CardTitle>
              <div className="flex items-center gap-3 mt-2">
                <Badge variant="outline">
                  {taskTypeLabels[resolvedTask.taskType] || resolvedTask.taskType}
                </Badge>
                <span className="flex items-center gap-1 text-sm text-muted-foreground">
                  <Clock className="size-3" />
                  截止: {new Date(instance.dueAt).toLocaleString("zh-CN")}
                </span>
                {isOverdue && (
                  <Badge variant="destructive">已过期</Badge>
                )}
                {instance.attemptsAllowed && (
                  <span className="text-sm text-muted-foreground">
                    最多 {instance.attemptsAllowed} 次提交
                  </span>
                )}
              </div>
            </div>
          </div>
        </CardHeader>
        {instance.description && (
          <>
            <Separator />
            <CardContent>
              <p className="text-sm text-muted-foreground">{instance.description}</p>
            </CardContent>
          </>
        )}
      </Card>

      {/* Runner */}
      {/* 等 session 解析完成才挂 runner — runner 的 localStorage draft key 必须含
          userId 才能避免同浏览器多账号串数据。 */}
      {userId ? (
        renderRunner(instance, resolvedTask, isPreview, userId)
      ) : (
        <div className="flex items-center justify-center py-10">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
          <span className="ml-2 text-sm text-muted-foreground">正在加载用户...</span>
        </div>
      )}
    </div>
  );
}

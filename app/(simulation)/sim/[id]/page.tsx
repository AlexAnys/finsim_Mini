"use client";

import { useEffect, useMemo, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { Loader2 } from "lucide-react";
import { hasSimulationDraft, SimulationRunner } from "@/components/simulation/simulation-runner";
import { NotFoundState, ForbiddenState } from "@/components/states";
import { resolveTaskForRunner } from "@/lib/utils/task-snapshot";
import { parseSpendingCardConfig } from "@/lib/student-card/spending";
import { readPlan, studentInstructions } from "@/lib/learning/plan";
import { HandedInNotice, type HandIns } from "@/components/student/handed-in-notice";
import { shouldShowHandedIn } from "@/lib/utils/student-task-action";
import { LoadError } from "@/components/states/load-error";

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
      systemPrompt: string | null;
    } | null;
    scoringCriteria: ScoringCriterion[];
    allocationSections: AllocationSection[];
  };
  class: {
    id: string;
    name: string;
  };
}

export default function SimulationPage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { data: session } = useSession();
  const taskInstanceId = params.id as string;
  const isPreview = searchParams.get("preview") === "true";
  const userId = session?.user?.id;

  const [instance, setInstance] = useState<TaskInstanceDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code: string | null; message: string } | null>(null);

  useEffect(() => {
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

        // If not simulation, redirect back to student task page
        if (data.task.taskType !== "simulation") {
          router.replace(`/tasks/${taskInstanceId}`);
          return;
        }

        setInstance(data);
      } catch {
        setError({ code: "NETWORK_ERROR", message: "网络错误，请稍后重试" });
      } finally {
        setLoading(false);
      }
    }
    fetchTask();
  }, [taskInstanceId, router]);

  // 交过了又从课表、通知进来：先说清楚，不直接开一段空白的新对话。
  // 本机还有没交的对话时照常打开，由作答页自己核对上一次交卷有没有成功。
  // 只在加载时判一次：交完以后草稿会清掉，不能这时把「提交成功」换掉。
  const redo = searchParams.get("redo");
  const handedIn = useMemo(
    () => (!isPreview && userId && instance?.handIns && shouldShowHandedIn(instance, redo) && !hasSimulationDraft(userId, instance.id) ? instance.handIns : null),
    [instance, userId, redo, isPreview],
  );

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
        <span className="ml-2 text-muted-foreground">加载模拟任务...</span>
      </div>
    );
  }

  // 模拟全屏页无 sidebar，出错时必须给用户中文返回 CTA，否则陷入死路。
  if (error) {
    // 已经结束、还没开放、不是发给你的：重试也没有用，只说清楚为什么
    const refused = error.code?.startsWith("TASK_INSTANCE_CLOSED")
      ? "这个模拟已经结束了"
      : ({ TASK_INSTANCE_DRAFT_NOT_VISIBLE: "这个模拟还没有开放", FORBIDDEN: "你还不能进入这个模拟" })[error.code ?? ""];
    if (refused) {
      return (
        <ForbiddenState
          title={refused}
          description={error.message || "这个模拟任务可能不属于你所在的班级。"}
          primaryAction={{ label: "退出模拟，返回作业列表", href: "/dashboard" }}
          secondaryAction={{ label: "查看课程", href: "/courses" }}
          fullPage
        />
      );
    }
    // 只有真的找不到才说「不存在」；断网、服务器出错、登录过期都让学生能重试
    if (error.code !== "NOT_FOUND") {
      return <LoadError message={error.message} back={{ href: "/dashboard", label: "退出模拟，返回作业列表" }} />;
    }
    return (
      <NotFoundState
        title="模拟任务不存在"
        description={error.message || "你访问的模拟任务不存在或已被删除。"}
        primaryAction={{ label: "退出模拟，返回作业列表", href: "/dashboard" }}
        secondaryAction={{ label: "查看课程", href: "/courses" }}
        fullPage
      />
    );
  }

  if (!instance) return null;
  // 等待 session 解析完成才挂 runner — runner 的 localStorage draft key 必须含 userId
  // 才能避免同浏览器多账号串数据（详见 runner 内 buildDraftKey 注释）。
  if (!userId) {
    return (
      <div className="flex h-screen items-center justify-center">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
        <span className="ml-2 text-muted-foreground">正在加载用户...</span>
      </div>
    );
  }

  if (handedIn) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper p-4">
        <HandedInNotice instance={instance} taskName={instance.title || instance.task.taskName} taskType="simulation" handIns={handedIn} />
      </div>
    );
  }

  // 交过、老师又关闭了的：以前打开是一段能聊、却交不上去的新对话
  if (!isPreview && instance.status === "closed" && instance.handIns?.latestSubmissionId) {
    return (
      <ForbiddenState
        title="这个模拟已经结束了"
        description="老师已经关闭了这个任务，不能再作答。你交过的那份还在。"
        primaryAction={{ label: "看我交的那份", href: `/grades?focus=${instance.handIns.latestSubmissionId}` }}
        secondaryAction={{ label: "退出模拟，返回作业列表", href: "/dashboard" }}
        fullPage
      />
    );
  }

  // Unit 17: 学生 runner 优先读 instance.taskSnapshot（publish 时刻冻结）。
  const { task, fromSnapshot } = resolveTaskForRunner(instance);
  void fromSnapshot;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const simConfig = (task as any).simulationConfig;
  if (!simConfig) return null;
  // 新教学模式：任务打开了才有，要求里加上公开的月均账本
  const plan = readPlan(simConfig.teachingPlan);

  return (
    <SimulationRunner
      taskName={task.taskName}
      userId={userId}
      evaluatorPersona={simConfig.evaluatorPersona || undefined}
      strictnessLevel={simConfig.strictnessLevel || "MODERATE"}
      systemPrompt={simConfig.systemPrompt || undefined}
      isPreview={isPreview}
      taskId={task.id}
      taskInstanceId={instance.id}
      taskVersion={instance.contentVersion}
      attemptsAllowed={instance.attemptsAllowed}
      taskConfig={{
        scenario: simConfig.scenario,
        openingLine: simConfig.openingLine,
        scoringCriteria: task.scoringCriteria.map((c) => ({
          id: c.id,
          label: c.name,
          maxScore: c.maxPoints,
          description: c.description,
        })),
        allocationSections: task.allocationSections.map((s) => ({
          label: s.label,
          items: s.items.map((item) => ({
            label: item.label,
            defaultValue: 0,
          })),
        })),
        requirements: plan
          ? studentInstructions(task, simConfig, plan)
          : task.requirements
            ? task.requirements.split("\n").filter(Boolean)
            : undefined,
        studentCard: parseSpendingCardConfig(simConfig.studentCard),
        teaching: plan ? { assessment: plan.mode === "assessment", interviewer: plan.role === "interviewer" } : undefined,
      }}
    />
  );
}

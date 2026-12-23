"use client";

import Link from "next/link";
import { ChevronRight, Clock, FileText, HelpCircle, MessageSquare, Play } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatRelativeDue } from "@/lib/utils/dashboard-formatters";
import { studentTaskAction } from "@/lib/utils/student-task-action";
import { RedoTaskButton } from "@/components/student/redo-task-button";

// One row of a student's task list: used by 「我的任务」 and by the 任务 tab of a course page.

export interface TaskItem {
  id: string;
  title?: string;
  taskName?: string;
  status: string; // instance status: published / closed / draft / archived
  studentStatus: string; // todo / submitted / grading / graded / failed / overdue
  taskType?: string;
  task?: { id: string; taskName: string; taskType: string };
  course?: { id: string; courseTitle: string } | null;
  chapter?: { id: string; title: string } | null;
  section?: { id: string; title: string } | null;
  slot?: "pre" | "in" | "post" | null;
  dueAt?: string | null;
  attemptsAllowed?: number | null;
  attemptsUsed?: number | null;
  canSubmit?: boolean;
  latestSubmissionId?: string | null;
}

export type TabKey = "todo" | "in_progress" | "graded" | "closed";

export const TAB_DEFS: Array<{ key: TabKey; label: string }> = [
  { key: "todo", label: "待办" },
  { key: "in_progress", label: "进行中" },
  { key: "graded", label: "已批改" },
  { key: "closed", label: "已结束" },
];

export const TASK_TYPE_OPTIONS: Array<{ key: string; label: string }> = [
  { key: "all", label: "全部类型" },
  { key: "simulation", label: "模拟对话" },
  { key: "quiz", label: "测验" },
  { key: "subjective", label: "主观题" },
];

const TASK_TYPE_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  simulation: MessageSquare,
  quiz: HelpCircle,
  subjective: FileText,
};

const TASK_TYPE_LABELS: Record<string, string> = {
  simulation: "模拟对话",
  quiz: "测验",
  subjective: "主观题",
};

const STUDENT_STATUS_LABELS: Record<string, string> = {
  todo: "待办",
  submitted: "已提交",
  grading: "已提交",
  graded: "已批改",
  failed: "已提交",
  overdue: "已过期",
};

export function classifyTab(task: TaskItem): TabKey | null {
  // closed instance with own submission -> 已结束 tab
  if (task.status === "closed") return "closed";
  // published path
  const ss = task.studentStatus;
  if (ss === "graded") return "graded";
  if (ss === "submitted" || ss === "grading" || ss === "failed") return "in_progress";
  // todo or overdue -> 待办
  return "todo";
}

export function taskAction(task: TaskItem) {
  return studentTaskAction({
    id: task.id,
    taskType: task.task?.taskType ?? task.taskType,
    instanceStatus: task.status,
    studentStatus: task.studentStatus,
    latestSubmissionId: task.latestSubmissionId,
    canSubmit: task.canSubmit,
  });
}

export function TaskRow({ task, hideCourse = false }: { task: TaskItem; hideCourse?: boolean }) {
  const type = task.task?.taskType ?? task.taskType ?? "subjective";
  const Icon = TASK_TYPE_ICONS[type] ?? FileText;
  const typeLabel = TASK_TYPE_LABELS[type] ?? type;
  const due = task.dueAt ? formatRelativeDue(task.dueAt) : null;
  const statusLabel = STUDENT_STATUS_LABELS[task.studentStatus] ?? task.studentStatus;
  const isClosed = task.status === "closed";

  const taskName = task.task?.taskName ?? task.taskName ?? task.title ?? "未命名任务";
  const metaParts = [
    hideCourse ? null : task.course?.courseTitle,
    task.chapter?.title,
    task.section?.title,
  ].filter(Boolean) as string[];

  const action = taskAction(task);
  const canNavigate =
    Boolean(task.canSubmit) ||
    task.studentStatus === "submitted" ||
    task.studentStatus === "grading" ||
    task.studentStatus === "failed" ||
    task.studentStatus === "graded" ||
    task.studentStatus === "overdue" ||
    isClosed;

  return (
    <div className="rounded-xl border border-line bg-surface px-4 py-3 shadow-fs">
      <div className="flex items-center gap-3">
        <div className="grid size-10 shrink-0 place-items-center rounded-[10px] bg-paper-alt">
          <Icon className="size-4 text-ink-3" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex flex-wrap items-center gap-1.5">
            <Badge variant="outline" className="text-[10.5px]">
              {typeLabel}
            </Badge>
            <Badge variant="secondary" className="bg-paper-alt text-[10.5px] text-ink-3">
              {statusLabel}
            </Badge>
            {isClosed && (
              <Badge variant="outline" className="border-amber-300 bg-amber-50 text-[10.5px] text-amber-800">
                已结束
              </Badge>
            )}
            {task.studentStatus === "overdue" && !isClosed && (
              <Badge variant="secondary" className="bg-warn-soft text-[10.5px] text-warn">
                迟交扣 20%
              </Badge>
            )}
            {due && !isClosed && (
              <Badge
                variant="secondary"
                className={cn(
                  "gap-1 text-[10.5px]",
                  due.isUrgent ? "bg-warn-soft text-warn" : "bg-paper-alt text-ink-3",
                )}
              >
                <Clock className="size-[10px]" />
                {due.label}
              </Badge>
            )}
          </div>
          <div className="text-[14px] font-semibold leading-snug text-ink">
            {taskName}
          </div>
          {metaParts.length > 0 && (
            <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11.5px] text-ink-4">
              {metaParts.map((p, i) => (
                <span key={`${task.id}-${i}`} className={i === 0 && !hideCourse ? "font-medium text-brand" : ""}>
                  {i > 0 && <span className="mr-1.5 text-ink-5">·</span>}
                  {p}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-col items-end gap-0.5">
          <Button
            size="sm"
            variant={task.studentStatus === "todo" && !isClosed ? "default" : "secondary"}
            className="h-8 min-w-[64px] shrink-0 gap-1 rounded-lg px-3 text-[12px] font-semibold"
            disabled={!canNavigate}
            asChild={canNavigate}
          >
            {canNavigate ? (
              <Link href={action.href}>
                {!isClosed && <Play className="size-[11px]" />}
                {action.label}
                {isClosed && <ChevronRight className="size-[12px]" />}
              </Link>
            ) : (
              <span>{action.label}</span>
            )}
          </Button>
          {action.redoHref && <RedoTaskButton href={action.redoHref} taskName={taskName} taskType={type} dueAt={task.dueAt} />}
        </div>
      </div>
    </div>
  );
}

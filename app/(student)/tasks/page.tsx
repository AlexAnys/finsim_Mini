"use client";

import { useEffect, useMemo, useState } from "react";
import { ListChecks, Loader2 } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  TAB_DEFS,
  TASK_TYPE_OPTIONS,
  TaskRow,
  classifyTab,
  type TabKey,
  type TaskItem,
} from "@/components/student/task-row";
import { LoadError } from "@/components/states/load-error";

interface DashboardSummary {
  tasks?: TaskItem[];
}

export default function StudentTasksListPage() {
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>("todo");
  const [courseFilter, setCourseFilter] = useState<string>("all");
  const [typeFilter, setTypeFilter] = useState<string>("all");

  useEffect(() => {
    let aborted = false;
    async function load() {
      try {
        const res = await fetch("/api/lms/dashboard/summary");
        const json = await res.json();
        if (aborted) return;
        if (!json.success) {
          setError(json.error?.message || "加载失败");
          return;
        }
        const data = json.data as DashboardSummary;
        setTasks(data.tasks ?? []);
      } catch {
        if (!aborted) setError("网络错误，请稍后重试");
      } finally {
        if (!aborted) setLoading(false);
      }
    }
    load();
    return () => {
      aborted = true;
    };
  }, []);

  const courseOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of tasks) {
      if (t.course?.id) map.set(t.course.id, t.course.courseTitle);
    }
    return [{ id: "all", title: "全部课程" }, ...Array.from(map.entries()).map(([id, title]) => ({ id, title }))];
  }, [tasks]);

  const tabCounts = useMemo(() => {
    const counts: Record<TabKey, number> = {
      todo: 0,
      in_progress: 0,
      graded: 0,
      closed: 0,
    };
    for (const t of tasks) {
      const key = classifyTab(t);
      if (key) counts[key]++;
    }
    return counts;
  }, [tasks]);

  const filtered = useMemo(() => {
    return tasks
      .filter((t) => classifyTab(t) === tab)
      .filter((t) => courseFilter === "all" || t.course?.id === courseFilter)
      .filter((t) => {
        if (typeFilter === "all") return true;
        const type = t.task?.taskType ?? t.taskType;
        return type === typeFilter;
      })
      .sort((a, b) => {
        const aDue = a.dueAt ? new Date(a.dueAt).getTime() : Infinity;
        const bDue = b.dueAt ? new Date(b.dueAt).getTime() : Infinity;
        return aDue - bDue;
      });
  }, [tasks, tab, courseFilter, typeFilter]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
        <span className="ml-2 text-muted-foreground">加载任务中心...</span>
      </div>
    );
  }

  if (error) {
    return (
      <LoadError message={error} />
    );
  }

  return (
    <div className="mx-auto max-w-[1280px] space-y-5 px-4 pb-10 pt-2 lg:px-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.15em] text-ink-3">
            <ListChecks className="size-3.5" />
            任务中心
          </div>
          <h1 className="mt-1 text-[26px] font-bold leading-tight tracking-tight text-ink">
            我的任务
          </h1>
          <p className="mt-1 text-[13px] text-ink-4">
            共 {tasks.length} 项任务 · 待办 {tabCounts.todo} · 进行中 {tabCounts.in_progress} · 已批改 {tabCounts.graded} · 已结束 {tabCounts.closed}
          </p>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-3">
        {/* 手机上四个标签放不下时横向滑动，不把整页撑宽（审计 2-6） */}
        <Tabs value={tab} onValueChange={(v) => setTab(v as TabKey)} className="max-w-full overflow-x-auto">
          <TabsList>
            {TAB_DEFS.map((t) => (
              <TabsTrigger key={t.key} value={t.key}>
                {t.label}（{tabCounts[t.key]}）
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <label className="inline-flex min-w-0 max-w-full items-center text-xs whitespace-nowrap text-ink-4">
            课程：
            <select
              value={courseFilter}
              onChange={(e) => setCourseFilter(e.target.value)}
              className="ml-1 min-w-0 max-w-56 rounded-md border border-line bg-surface px-2 py-1 text-xs any-pointer-coarse:h-9"
            >
              {courseOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
          </label>

          <label className="inline-flex min-w-0 max-w-full items-center text-xs whitespace-nowrap text-ink-4">
            类型：
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="ml-1 min-w-0 max-w-56 rounded-md border border-line bg-surface px-2 py-1 text-xs any-pointer-coarse:h-9"
            >
              {TASK_TYPE_OPTIONS.map((t) => (
                <option key={t.key} value={t.key}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {filtered.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16 text-center text-sm text-ink-4">
            <ListChecks className="size-10 text-ink-5" />
            <p className="mt-3">当前筛选下暂无任务</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {filtered.map((task) => (
            <TaskRow key={task.id} task={task} />
          ))}
        </div>
      )}
    </div>
  );
}


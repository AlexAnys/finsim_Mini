"use client";

import { ListChecks } from "lucide-react";
import { TAB_DEFS, TaskRow, classifyTab, type TaskItem } from "@/components/student/task-row";

/** 课程页「任务」：这门课里我的全部任务，按待办 / 进行中 / 已批改 / 已结束分组（审计 D4）。 */
export function CourseTasksTab({ tasks }: { tasks: TaskItem[] }) {
  if (tasks.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-16 text-sm text-ink-4">
        <ListChecks className="size-10 text-ink-5" />
        这门课还没有发布任务
      </div>
    );
  }
  const byDue = (a: TaskItem, b: TaskItem) =>
    (a.dueAt ? new Date(a.dueAt).getTime() : Infinity) - (b.dueAt ? new Date(b.dueAt).getTime() : Infinity);
  return (
    <div className="mt-7 space-y-6">
      {TAB_DEFS.map(({ key, label }) => {
        const group = tasks.filter((t) => classifyTab(t) === key).sort(byDue);
        if (group.length === 0) return null;
        return (
          <section key={key}>
            <h3 className="mb-2.5 text-[13px] font-semibold text-ink-2">
              {label} <span className="fs-num text-ink-4">{group.length}</span>
            </h3>
            <div className="space-y-2">
              {group.map((t) => (
                <TaskRow key={t.id} task={t} hideCourse />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

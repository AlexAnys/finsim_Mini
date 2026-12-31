"use client";

import Link from "next/link";
import { cn } from "@/lib/utils";

export type InsightsView = "data" | "questions";

const VIEWS = [
  { key: "data", label: "教学数据", href: "/teacher/analytics-v2" },
  { key: "questions", label: "学生提问", href: "/teacher/analytics-v2?view=questions" },
] as const;

// 数据洞察里的两个视图：按课程的教学数据，和全部课程的学生提问
export function InsightsViewSwitch({ active }: { active: InsightsView }) {
  return (
    <nav aria-label="数据洞察视图" className="inline-flex rounded-lg bg-muted p-[3px] text-[13px]">
      {VIEWS.map((view) => (
        <Link
          key={view.key}
          href={view.href}
          aria-current={active === view.key ? "page" : undefined}
          className={cn(
            "touch-target inline-flex items-center rounded-md px-3 py-1 font-medium transition-colors",
            active === view.key ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {view.label}
        </Link>
      ))}
    </nav>
  );
}

"use client";

import { useState } from "react";
import { Check, ChevronDown, Clock } from "lucide-react";
import { cn } from "@/lib/utils";
import { WizardCard } from "./wizard-card";
import { TASK_TYPE_META, type TaskType } from "./wizard-types";

interface WizardStepTypeProps {
  taskType: TaskType;
  onChange: (type: TaskType) => void;
}

export function WizardStepType({ taskType, onChange }: WizardStepTypeProps) {
  const [expanded, setExpanded] = useState(taskType !== "simulation");

  function renderType(type: TaskType) {
    const meta = TASK_TYPE_META[type];
    const selected = taskType === type;
    const Icon = meta.icon;
    return (
      <button
        type="button"
        aria-pressed={selected}
        onClick={() => onChange(type)}
        className={cn(
          "flex w-full cursor-pointer flex-col gap-2.5 rounded-xl border-2 p-[18px] text-left transition-colors",
          selected ? cn(meta.softClass, meta.borderClass, "shadow-fs") : "border-line bg-surface hover:border-line-2"
        )}
      >
        <span className="flex w-full items-center gap-2">
          <span className={cn("grid size-9 place-items-center rounded-[10px] text-white", meta.bgClass)}>
            <Icon className="size-4" />
          </span>
          <span className="text-[15px] font-semibold text-ink">{meta.label}</span>
          {type === "simulation" && (
            <span className="rounded-full bg-sim px-2 py-0.5 text-xs font-semibold text-white">推荐</span>
          )}
          {selected && (
            <span className={cn("ml-auto grid size-[22px] place-items-center rounded-full text-white", meta.bgClass)}>
              <Check className="size-3" />
            </span>
          )}
        </span>
        <span className="text-sm text-ink-2">{meta.desc}</span>
        <span className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-3">
          {meta.stats.map((stat) => (
            <span key={stat} className="inline-flex items-center gap-1.5">
              <span className={cn("size-1 rounded-full", meta.bgClass)} />
              {stat}
            </span>
          ))}
        </span>
        <span className="mt-auto inline-flex items-center gap-1 text-xs text-ink-3">
          <Clock className="size-3" /> {meta.time}
        </span>
      </button>
    );
  }

  return (
    <WizardCard
      title="选择任务类型"
      subtitle="不同类型的任务学生端体验不同，创建流程也不同。"
    >
      {renderType("simulation")}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="inline-flex cursor-pointer items-center gap-1 py-2 text-sm font-semibold text-ink-2"
        >
          其他任务类型
          <ChevronDown className={cn("size-4", expanded && "rotate-180")} />
        </button>
        <span className="text-xs text-ink-3">
          测验、主观题
          {!expanded && taskType !== "simulation" && `（已选${TASK_TYPE_META[taskType].label}）`}
        </span>
      </div>
      {expanded && (
        <div className="grid gap-3.5 sm:grid-cols-2">
          {renderType("quiz")}
          {renderType("subjective")}
        </div>
      )}
      <div className="rounded-lg bg-paper-alt px-3.5 py-3 text-xs leading-relaxed text-ink-3">
        选中后可以在下一步开始填详情。类型确定后不建议再改（配置结构会重置）。
      </div>
    </WizardCard>
  );
}

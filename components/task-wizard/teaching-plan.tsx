"use client";

/**
 * 新教学模式（试做功能 teaching_mode）的出题设置，取自 T3 交接包 02 的「考核方式与案例事实」。
 * 只在开关对这位老师打开时显示；不勾选就和原来完全一样。评分暂不变。
 */
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { SpendingCardConfig } from "@/lib/student-card/spending";
import { cardPlanCheck, defaultPlan, type TeachingPlan } from "@/lib/learning/plan";

type Props = {
  value: TeachingPlan | null;
  onChange: (next: TeachingPlan | null) => void;
  card?: SpendingCardConfig | null;
  error?: string;
};
const selectStyle = "rounded-md border border-line bg-surface px-2 py-2 text-sm min-w-0";

export function TeachingPlanEditor({ value: plan, onChange, card, error }: Props) {
  const check = plan && card ? cardPlanCheck(plan, card) : undefined;
  const warning = !error ? check?.error ?? check?.warning : undefined;
  return (
    <section className="space-y-4 rounded-xl border border-line bg-surface p-4 text-sm" data-testid="teaching-plan-editor">
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-1"
          checked={!!plan}
          onChange={(e) => onChange(e.target.checked ? defaultPlan() : null)}
        />
        <span>
          <span className="font-semibold">试用新教学模式</span>
          <span className="mt-1 block text-xs text-ink-3">
            只对这个任务生效：客户只回答学生问到的事，不反问学生自己的情况；按你写的核定事实和月均账本回答。可设为考核（关提示和学习伙伴）。评分方式暂不变。
          </span>
        </span>
      </label>
      {plan && (
        <PlanFields plan={plan} onChange={onChange} />
      )}
      {warning && <p className="text-amber-700">{warning}</p>}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </section>
  );
}

function PlanFields({ plan, onChange }: { plan: TeachingPlan; onChange: (next: TeachingPlan) => void }) {
  function set(p: Partial<TeachingPlan>) {
    onChange({ ...plan, ...p });
  }
  function editRow(index: number, patch: Partial<TeachingPlan["ledger"][number]>) {
    set({ ledger: plan.ledger.map((r, i) => (i === index ? { ...r, ...patch } : r)) });
  }
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1">
          作答模式
          <select className={selectStyle} value={plan.mode} onChange={(e) => set({ mode: e.target.value as TeachingPlan["mode"] })}>
            <option value="practice">练习 · 允许学习提示</option>
            <option value="assessment">考核 · 关闭提示和学习伙伴</option>
          </select>
        </label>
        <label className="grid gap-1">
          对话分工
          <select className={selectStyle} value={plan.role} onChange={(e) => set({ role: e.target.value as TeachingPlan["role"] })}>
            <option value="customer">学生访谈，AI 扮演客户</option>
            <option value="interviewer">AI 提问，学生解释与反思</option>
          </select>
        </label>
      </div>
      <label className="grid gap-1">
        角色掌握的事实与边界（不在题面展示）
        <Textarea
          maxLength={5000}
          rows={3}
          value={plan.privateFacts}
          onChange={(e) => set({ privateFacts: e.target.value })}
          placeholder="例如：问到续费时才说明有重复订阅。常用服务要保留，方案合理就确认，不再追加要求。"
        />
        <span className="text-xs text-ink-3">写角色知道的事实、何时透露、能接受什么。不要填标准答案或真实个人信息。</span>
      </label>
      <div className="flex items-center justify-between gap-2">
        <div>
          <b>可选月均账本</b>
          <p className="text-xs text-ink-3">项目和原额会显示给学生。最低预算只给角色和老师核对。</p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={plan.ledger.length >= 20}
          onClick={() => set({ ledger: [...plan.ledger, { category: "", original: 0 }] })}
        >
          <Plus className="size-4" />
          加项目
        </Button>
      </div>
      {plan.ledger.length > 0 && (
        <div className="grid grid-cols-[1.3fr_1fr_1fr_auto] items-center gap-2 text-xs">
          <span>项目</span>
          <span>原额（元）</span>
          <span>最低预算</span>
          <span />
          {plan.ledger.map((row, i) => (
            <div className="contents" key={i}>
              <Input
                aria-label={"账本项目" + (i + 1)}
                maxLength={40}
                value={row.category}
                onChange={(e) => editRow(i, { category: e.target.value })}
              />
              <Input
                aria-label={"月均原额" + (i + 1)}
                type="number"
                min={0}
                step="any"
                value={row.original || ""}
                placeholder="0"
                onChange={(e) => editRow(i, { original: Number(e.target.value) })}
              />
              <Input
                aria-label={"最低预算" + (i + 1)}
                type="number"
                min={0}
                step="any"
                value={row.minimum ?? ""}
                placeholder="可选"
                onChange={(e) => editRow(i, { minimum: e.target.value === "" ? undefined : Number(e.target.value) })}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="移除账本项目"
                onClick={() => set({ ledger: plan.ledger.filter((_, n) => n !== i) })}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

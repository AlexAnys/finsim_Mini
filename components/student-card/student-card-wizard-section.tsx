"use client";

import { Plus, Trash2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { WizardCard } from "@/components/task-wizard/wizard-card";
import {
  formatMoney,
  MAX_CARD_ITEMS,
  parseAmount,
  spendingCardConfigSchema,
  type SpendingCardConfig,
} from "@/lib/student-card/spending";

/** 出题向导里「学生作答卡」这一块的表单（全是字符串，提交时再转成卡片设置）。 */
export interface StudentCardForm {
  enabled: boolean;
  clientName: string;
  monthlyIncome: string;
  monthlyExpense: string;
  targetSurplus: string;
  /** 学生至少、最多选几项（空 = 不另限制，学生自选 1–8 项） */
  minItems?: string;
  maxItems?: string;
  /** 预填给学生的消费项（可以一项都没有：学生根据对话自己选、自己加） */
  items: Array<{ category: string; original: string }>;
}

export function emptyStudentCardForm(): StudentCardForm {
  return {
    enabled: false,
    clientName: "",
    monthlyIncome: "",
    monthlyExpense: "",
    targetSurplus: "",
    items: [],
  };
}

/** 从任务草稿里恢复老师填了一半的卡片设置；形状不对就当没有。 */
export function restoreStudentCardForm(raw: unknown): StudentCardForm | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const items = Array.isArray(d.items)
    ? d.items.slice(0, MAX_CARD_ITEMS).map((it) => {
        const x = it && typeof it === "object" ? (it as Record<string, unknown>) : {};
        return { category: str(x.category), original: str(x.original) };
      })
    : [];
  return {
    enabled: d.enabled === true,
    clientName: str(d.clientName),
    monthlyIncome: str(d.monthlyIncome),
    monthlyExpense: str(d.monthlyExpense),
    targetSurplus: str(d.targetSurplus),
    ...(str(d.minItems) ? { minItems: str(d.minItems) } : {}),
    ...(str(d.maxItems) ? { maxItems: str(d.maxItems) } : {}),
    items,
  };
}

/** 没启用返回 { config: null }；填得不对返回 error（中文，给老师看）。 */
export function toSpendingCardConfig(form: StudentCardForm): { config: SpendingCardConfig | null; error?: string } {
  if (!form.enabled) return { config: null };
  const income = parseAmount(form.monthlyIncome);
  const expense = parseAmount(form.monthlyExpense);
  const target = parseAmount(form.targetSurplus);
  if (!(income > 0)) return { config: null, error: "请填写客户的月收入" };
  if (!(expense >= 0)) return { config: null, error: "请填写客户原来的月支出" };
  if (!(target >= 0)) return { config: null, error: "请填写目标月结余" };
  // 两格都空的预填行不算（学生作答时从自己加的项开始）
  const items = form.items
    .map((it) => {
      const original = parseAmount(it.original);
      return {
        ...(it.category.trim() ? { category: it.category.trim() } : {}),
        ...(Number.isFinite(original) && original >= 0 ? { original } : {}),
      };
    })
    .filter((it) => it.category !== undefined || it.original !== undefined);
  const max = form.maxItems ? Number(form.maxItems) : MAX_CARD_ITEMS;
  if (Number(form.minItems || 1) > max) return { config: null, error: "最少项数不能超过最多项数" };
  if (items.length > max) return { config: null, error: "预填项数超过了最多项数，请减少预填或提高上限" };
  const parsed = spendingCardConfigSchema.safeParse({
    ...(form.minItems ? { minItems: Number(form.minItems) } : {}),
    ...(form.maxItems ? { maxItems: max } : {}),
    template: "spending_optimization",
    version: 1,
    ...(form.clientName.trim() ? { clientName: form.clientName.trim() } : {}),
    monthlyIncome: income,
    monthlyExpense: expense,
    targetSurplus: target,
    items,
  });
  return parsed.success ? { config: parsed.data } : { config: null, error: "学生作答卡里的数字或文字超出范围，请检查" };
}

export const CARD_REVIEW_REMINDER =
  "系统会核对卡片的计算结果，AI 初评不单独核查整张卡片，请在公布成绩前结合卡片复核。";

export function StudentCardWizardSection({
  value,
  onChange,
  error,
}: {
  value: StudentCardForm;
  onChange: (next: StudentCardForm) => void;
  error?: string;
}) {
  const set = (patch: Partial<StudentCardForm>) => onChange({ ...value, ...patch });
  const setItem = (i: number, patch: Partial<StudentCardForm["items"][number]>) =>
    set({ items: value.items.map((it, j) => (j === i ? { ...it, ...patch } : it)) });
  const addItem = () => set({ items: [...value.items, { category: "", original: "" }].slice(0, MAX_CARD_ITEMS) });
  const removeItem = (i: number) => set({ items: value.items.filter((_, j) => j !== i) });
  const income = parseAmount(value.monthlyIncome);
  const expense = parseAmount(value.monthlyExpense);
  const baseSurplus = Number.isFinite(income) && Number.isFinite(expense) ? income - expense : NaN;

  return (
    <WizardCard
      title="学生作答卡（试做）"
      subtitle="学生在对话右边一边聊一边填消费优化卡，要优化哪些消费由学生根据对话自己选、自己加，可以把卡发给客户确认；你批改时会看到完整对话和卡片，算错的会标出来。"
      extra={
        <label className="flex shrink-0 items-center gap-2 text-[12.5px] text-ink-3">
          <Switch checked={value.enabled} onCheckedChange={(enabled) => set({ enabled })} aria-label="在这个任务里用消费优化卡" />
          用消费优化卡
        </label>
      }
    >
      {!value.enabled ? (
        <p className="m-0 text-[12px] text-ink-5">不打开时，学生右边仍是原来的资产配置。</p>
      ) : (
        <div className="space-y-3.5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label className="text-xs">客户称呼</Label>
              <Input value={value.clientName} maxLength={20} placeholder="例如：小林" onChange={(e) => set({ clientName: e.target.value })} />
            </div>
            <div>
              <Label className="text-xs">月收入（元）</Label>
              <Input inputMode="decimal" value={value.monthlyIncome} placeholder="例如：9000" onChange={(e) => set({ monthlyIncome: e.target.value })} />
            </div>
            <div>
              <Label className="text-xs">原月支出（元）</Label>
              <Input inputMode="decimal" value={value.monthlyExpense} placeholder="例如：7400" onChange={(e) => set({ monthlyExpense: e.target.value })} />
            </div>
            <div>
              <Label className="text-xs">目标月结余（元）</Label>
              <Input inputMode="decimal" value={value.targetSurplus} placeholder="例如：2500" onChange={(e) => set({ targetSurplus: e.target.value })} />
            </div>
          </div>
          <p className="m-0 text-[12px] text-ink-4">
            原月结余 = 月收入 − 原月支出：<b className="tabular-nums text-ink-2">{Number.isFinite(baseSurplus) ? `${formatMoney(baseSurplus)} 元` : "填好上面两项后自动算"}</b>
          </p>
          <div className="space-y-2">
            <Label className="text-xs">要优化的消费</Label>
            <p className="m-0 text-[12px] text-ink-4">
              默认由学生根据对话自己选、自己加（每张卡 1–{MAX_CARD_ITEMS} 项）。想给学生起个头，可以在这里预填几项，学生仍可修改或删掉。设了最少项数时，只算类别不同、金额确实有调整的项目。
            </p>
            <div className="grid grid-cols-2 gap-3">
              {(["minItems", "maxItems"] as const).map((key) => (
                <label className="grid gap-1 text-xs" key={key}>
                  {key === "minItems" ? "最少项数" : "最多项数"}
                  <select
                    className="h-9 rounded-md border border-line bg-surface px-2 text-sm"
                    value={value[key] ?? ""}
                    onChange={(e) => set({ [key]: e.target.value })}
                  >
                    <option value="">不另限制</option>
                    {Array.from({ length: MAX_CARD_ITEMS }, (_, i) => (
                      <option key={i} value={i + 1}>{i + 1} 项</option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            {value.items.map((it, i) => (
              <div key={i} className="flex items-center gap-2">
                <span className="w-6 shrink-0 text-[12px] font-semibold text-brand">{String(i + 1).padStart(2, "0")}</span>
                <Input aria-label={`预填第 ${i + 1} 项消费类别`} value={it.category} maxLength={40} placeholder="类别，例如：服饰鞋包" onChange={(e) => setItem(i, { category: e.target.value })} className="flex-1" />
                <Input aria-label={`预填第 ${i + 1} 项原来每月金额`} inputMode="decimal" value={it.original} placeholder="原每月金额" onChange={(e) => setItem(i, { original: e.target.value })} className="w-32 text-right tabular-nums" />
                <button type="button" aria-label={`去掉预填的第 ${i + 1} 项`} onClick={() => removeItem(i)} className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-ink-4 hover:bg-paper-alt">
                  <Trash2 className="size-4" aria-hidden="true" />
                </button>
              </div>
            ))}
            {value.items.length < Number(value.maxItems || MAX_CARD_ITEMS) && (
              <button type="button" onClick={addItem} className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-[12.5px] font-medium text-brand hover:bg-brand-soft">
                <Plus className="size-3.5" aria-hidden="true" />
                预填一项
              </button>
            )}
          </div>
          <p className="m-0 rounded-md bg-paper-alt px-3 py-2 text-sm leading-relaxed text-ink-2">
            学生要自己计算每月节省、月结余、结余率和目标缺口，核对结果只给你看。
            {CARD_REVIEW_REMINDER}
          </p>
          {error && <p className="m-0 text-[12px] text-danger">{error}</p>}
        </div>
      )}
    </WizardCard>
  );
}

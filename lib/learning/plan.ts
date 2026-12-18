import { z } from "zod";
import { categoryKey, spendingLimits, type SpendingCardConfig } from "@/lib/student-card/spending";

/**
 * 新教学模式（取自 T3 交接包 02）：按任务可选的试做功能。
 * 任务的模拟对话配置里有 teachingPlan 才算打开；没有就完全走原来的对话。
 * 说明见 agent_docs/teaching-mode.md。
 */
export const TEACHING_FEATURE = "teaching_mode";

const money = z.number().nonnegative().max(100_000_000);
const ledgerRow = z
  .object({
    category: z.string().trim().min(1, "请填写账本项目").max(40),
    original: money,
    minimum: money.optional(),
  })
  .refine((r) => r.minimum === undefined || r.minimum <= r.original, "最低预算超过原金额");

export const teachingPlanSchema = z
  .object({
    mode: z.enum(["practice", "assessment"]).default("practice"),
    role: z.enum(["customer", "interviewer"]).default("customer"),
    privateFacts: z.string().trim().max(5000).default(""),
    ledger: z.array(ledgerRow).max(20).default([]),
  })
  .refine((p) => new Set(p.ledger.map((r) => categoryKey(r.category))).size === p.ledger.length, "账本项目不能重复");
export type TeachingPlan = z.infer<typeof teachingPlanSchema>;

export function defaultPlan(): TeachingPlan {
  return teachingPlanSchema.parse({});
}

/** 任务没开新教学模式（或存的设置不合法）时返回 null，调用方照旧处理。 */
export function readPlan(raw: unknown): TeachingPlan | null {
  if (!raw || typeof raw !== "object") return null;
  const result = teachingPlanSchema.safeParse(raw);
  return result.success ? result.data : null;
}

export function publicLedger(plan: TeachingPlan) {
  return plan.ledger.map((r) => r.category + " " + r.original + " 元").join("、");
}

/** 老师要能用已知账本凑出一个达标方案；学生仍可提出账本外的项目由老师核对。 */
export function cardPlanCheck(plan: TeachingPlan, card: SpendingCardConfig): { error?: string; warning?: string } {
  if (plan.role === "interviewer") return { error: "消费优化卡适用于学生访谈客户，请切换对话分工或关闭卡片。" };
  if (card.targetSurplus > card.monthlyIncome) return { error: "目标结余超过月收入，请核对金额。" };
  if (!plan.ledger.length) return {};
  const sum = plan.ledger.reduce((s, r) => s + r.original, 0);
  if (sum > card.monthlyExpense + 0.001) return { error: "账本合计超过原支出，请核对总计或重复子项。" };
  const { min, max } = spendingLimits(card);
  const caps = plan.ledger.map((r) => r.original - (r.minimum ?? 0)).sort((a, b) => b - a);
  const gap = card.targetSurplus - card.monthlyIncome + card.monthlyExpense;
  if (card.minItems && caps.filter((x) => x > 0).length < min) {
    return { error: "账本中可以节省的项目不足 " + min + " 项，请补充账本或降低最少项数。" };
  }
  const count = Math.min(caps.length, max);
  const best = caps.slice(0, count).reduce((s, x) => s + x, 0);
  if (best + 0.001 < gap) return { error: "从账本选 " + count + " 项最多节省 " + Number(best.toFixed(2)) + " 元，无法达到目标。请补充账本或调整上限、预算和目标。" };
  const worst = caps.slice(-min).reduce((s, x) => s + x, 0);
  if (worst + 0.001 < gap) return { warning: "部分组合无法达到目标。学生可以增减或更换项目，也可按题目要求说明缺口。" };
  return {};
}

/** 打开新教学模式的任务给学生看的要求：题目要求 + 对话要求 + 公开账本（去重）。 */
export function studentInstructions(
  task: { requirements?: string | null },
  config: { dialogueRequirements?: string | null },
  plan: TeachingPlan,
) {
  const ledger = publicLedger(plan);
  return [
    ...new Set(
      [task.requirements, config.dialogueRequirements, ledger && "月均账本（元） · " + ledger]
        .flatMap((text) => text?.split("\n") ?? [])
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  ];
}

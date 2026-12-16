import { z } from "zod";

/**
 * 学生作答卡 · 消费优化卡（模板 spending_optimization v1）。
 *
 * 纯函数、前后端共用：
 * - 老师出题时填的卡片设置（config）和学生填的内容（answer）的校验；
 * - 计算核对：学生自己算每项省多少、每月节省、月结余、结余率、目标缺口，这里只核对不替学生算；
 * - 原话来源：学生写的「客户原话」是点选引用的、在对话里能找到的，还是学生自己写的。
 *   自己写也可以（老师 2026-12 反馈），只标来源给老师看，不算错。
 *
 * 要优化哪些消费、几项，由学生根据对话自己定（老师 2026-12 反馈）；老师出题时可以预填几项给学生起个头。
 *
 * 提交时服务端会用同一套函数重算一次并存下结果，不信前端传来的核对结果。
 */

export const SPENDING_TEMPLATE = "spending_optimization" as const;
/** 一张卡最多几项消费（学生自己加，老师预填也算在内） */
export const MAX_CARD_ITEMS = 8;

const amount = z.number().min(0).max(100_000_000);
const itemLimit = z.number().int().min(1).max(MAX_CARD_ITEMS);

export const spendingCardConfigSchema = z.object({
  template: z.literal(SPENDING_TEMPLATE),
  version: z.literal(1),
  /** 卡片上显示的客户称呼，例如「小林」 */
  clientName: z.string().trim().max(20).optional(),
  monthlyIncome: z.number().positive().max(100_000_000),
  monthlyExpense: amount,
  targetSurplus: amount,
  /** 老师可规定学生至少、最多选几项；旧任务没有这两个字段，沿用学生自选 1–8 项。 */
  minItems: itemLimit.optional(),
  maxItems: itemLimit.optional(),
  /**
   * 老师预填的消费项（类别、原金额），学生作答时作为起点，仍可改、删、加。
   * 可以一项都不填（学生从一项空白开始）；早期任务存的是两项空白。
   */
  items: z
    .array(
      z.object({
        category: z.string().trim().max(40).optional(),
        original: amount.optional(),
      }),
    )
    .max(MAX_CARD_ITEMS),
}).refine((c) => Math.max(c.minItems ?? 1, c.items.length) <= (c.maxItems ?? MAX_CARD_ITEMS), {
  message: "最少项数和预填项数都不能超过最多项数",
});
export type SpendingCardConfig = z.infer<typeof spendingCardConfigSchema>;

const text = (max: number) => z.string().max(max).default("");

/** 客户原话格的字数上限；点选引用时按这个截断 */
export const SPENDING_QUOTE_MAX = 500;

export const spendingCardItemAnswerSchema = z.object({
  category: text(40),
  original: text(20),
  adjusted: text(20),
  saved: text(20),
  quote: text(SPENDING_QUOTE_MAX),
  /** 点「引用到卡片」时记下的消息 id；手打的引用没有 */
  quoteMessageId: z.string().max(120).optional(),
  motive: text(1000),
  method: text(1000),
});
export type SpendingCardItemAnswer = z.infer<typeof spendingCardItemAnswerSchema>;

export const CARD_STATUSES = ["draft", "pending", "confirmed", "objection"] as const;
export type CardStatus = (typeof CARD_STATUSES)[number];
export const CARD_VERDICTS = ["confirmed", "objection"] as const;
export type CardVerdict = (typeof CARD_VERDICTS)[number];

export const spendingCardAnswerSchema = z.object({
  items: z.array(spendingCardItemAnswerSchema).max(MAX_CARD_ITEMS),
  summary: z.object({
    saved: text(20),
    surplus: text(20),
    rate: text(20),
    gap: text(20),
  }),
  status: z.enum(CARD_STATUSES).default("draft"),
  clientOpinion: text(2000),
  /** 每次发给客户的记录：客户回应那条消息的 id 和表态 */
  sends: z
    .array(
      z.object({
        ts: z.string().max(40),
        messageId: z.string().max(120).optional(),
        verdict: z.enum(CARD_VERDICTS).optional(),
      }),
    )
    .max(20)
    .default([]),
});
export type SpendingCardAnswer = z.infer<typeof spendingCardAnswerSchema>;

export const CARD_STATUS_LABELS: Record<CardStatus, string> = {
  draft: "初稿",
  pending: "待客户确认",
  confirmed: "客户已确认",
  objection: "客户有意见",
};

export function parseSpendingCardConfig(raw: unknown): SpendingCardConfig | null {
  const parsed = spendingCardConfigSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function emptySpendingItem(preset?: { category?: string; original?: number }): SpendingCardItemAnswer {
  return {
    category: preset?.category ?? "",
    original: preset?.original !== undefined ? String(preset.original) : "",
    adjusted: "",
    saved: "",
    quote: "",
    motive: "",
    method: "",
  };
}

export function spendingLimits(config: SpendingCardConfig) {
  const min = config.minItems ?? 1;
  const max = config.maxItems ?? MAX_CARD_ITEMS;
  return { min, max, label: min === max ? String(min) : `${min}–${max}` };
}

export function categoryKey(name: string) {
  return name.normalize("NFKC").replace(/\s/g, "").toLowerCase();
}

/**
 * 项数是否符合老师的要求；返回给学生看的提示，没问题返回 undefined。
 * 老师明确设了最少项数时，还要求有这么多项不同类别、金额确实有调整的消费；没设的旧任务照旧可以交未写完的卡。
 */
export function spendingRangeIssue(config: SpendingCardConfig, answer?: SpendingCardAnswer | null): string | undefined {
  const { min, max, label } = spendingLimits(config);
  if (!answer && !config.minItems) return;
  if (!answer || answer.items.length < min || answer.items.length > max) return `请保留 ${label} 项消费`;
  if (!config.minItems) return;
  const changed = new Set(answer.items.flatMap((item) => {
    const name = categoryKey(item.category);
    const before = parseAmount(item.original);
    const after = parseAmount(item.adjusted);
    return name && before >= 0 && after >= 0 && before !== after ? [name] : [];
  }));
  if (changed.size < min) return `请填写至少 ${min} 项不同的消费和调整前后的金额，金额不变的项目不计入`;
}

export function emptySpendingAnswer(config: SpendingCardConfig): SpendingCardAnswer {
  return {
    // 老师没预填就从空白开始（老师设了最少项数就先列够这么多行），学生自己加
    items: Array.from({ length: Math.max(config.minItems ?? 1, config.items.length) }, (_, i) => emptySpendingItem(config.items[i])),
    summary: { saved: "", surplus: "", rate: "", gap: "" },
    status: "draft",
    clientOpinion: "",
    sends: [],
  };
}

/** 学生手填的数字：允许千分位逗号、空格、「元」「%」「¥」。空或看不懂返回 NaN。 */
export function parseAmount(raw: string | undefined | null): number {
  const s = String(raw ?? "").replace(/[,，\s元%％¥￥]/g, "");
  if (s === "" || !/^-?\d+(\.\d+)?$/.test(s)) return NaN;
  return Number(s);
}

function decimalsOf(raw: string): number {
  const s = String(raw).replace(/[,，\s元%％¥￥]/g, "");
  const dot = s.indexOf(".");
  return dot === -1 ? 0 : Math.min(s.length - dot - 1, 4);
}

export type NumberMarkStatus = "ok" | "wrong" | "empty" | "na";
export interface NumberMark {
  status: NumberMarkStatus;
  /** 系统按学生自己填的金额算出的应得值（na 时没有） */
  expected?: number;
}

/**
 * 核对一个学生算的数：按学生写的小数位四舍五入后一致就算对
 * （写 32 或 32.2 或 32.22 都对，写 33 不对）。
 */
export function markNumber(raw: string, expected: number): NumberMark {
  if (String(raw ?? "").trim() === "") return { status: "empty", expected: Number.isFinite(expected) ? expected : undefined };
  if (!Number.isFinite(expected)) return { status: "na" };
  const value = parseAmount(raw);
  if (!Number.isFinite(value)) return { status: "wrong", expected };
  const factor = 10 ** decimalsOf(raw);
  // 负数也按绝对值四舍五入（-12.5 → -13，和学生手算一致）
  const rounded = (Math.sign(expected) * Math.round((Math.abs(expected) + 1e-12) * factor)) / factor;
  return { status: Math.abs(value - rounded) < 1e-9 || Math.abs(value - expected) < 1e-9 ? "ok" : "wrong", expected };
}

/**
 * 不计入核算的行：保留行号（证据和显示不乱），但空行、没动过的预填行、金额没变的行不算分。
 * 编出来的节省、看不懂的金额不会被这条规则藏起来。
 */
type ReferenceRows = SpendingCardConfig["items"];
export type SkippedRow = "empty" | "unchanged" | "preset";
function skippedSpendingRow(item: SpendingCardItemAnswer, references: ReferenceRows): SkippedRow | undefined {
  const { category, original, adjusted, saved, quote, motive, method } = item;
  if (![category, original, adjusted, saved, quote, motive, method].some((v) => v.trim())) return "empty";
  const before = parseAmount(original);
  if (!adjusted.trim() && !saved.trim() && !method.trim() && references.some((row) =>
    categoryKey(row.category ?? "") === categoryKey(category) &&
    (row.original === undefined ? !original.trim() : row.original === before)
  )) return "preset";
  if (before >= 0 && before === parseAmount(adjusted) && (!saved.trim() || parseAmount(saved) === 0)) return "unchanged";
}

export interface SpendingExpected {
  baseSurplus: number;
  skipped: Array<SkippedRow | undefined>;
  savedEach: number[];
  saved: number;
  surplus: number;
  rate: number;
  gap: number;
}

/**
 * 按学生填的「原金额 → 调整后」推出各项应得值；有一项没填全，汇总就无法核对（NaN）。
 * 只看学生卡上的数：老师预填的原金额已经在卡上，学生可以增删项，不能再按位置对回预填。
 */
export function expectedSpending(config: SpendingCardConfig, answer: SpendingCardAnswer): SpendingExpected {
  const baseSurplus = config.monthlyIncome - config.monthlyExpense;
  const skipped = answer.items.map((it) => skippedSpendingRow(it, config.items));
  const savedEach = answer.items.map((it, i) => (skipped[i] ? 0 : parseAmount(it.original) - parseAmount(it.adjusted)));
  const hasWork = skipped.some((reason) => !reason);
  const saved = hasWork && savedEach.every(Number.isFinite) ? savedEach.reduce((s, x) => s + x, 0) : NaN;
  const surplus = baseSurplus + saved;
  return {
    baseSurplus,
    skipped,
    savedEach,
    saved,
    surplus,
    rate: (surplus / config.monthlyIncome) * 100,
    gap: Math.max(0, config.targetSurplus - surplus),
  };
}

export interface TranscriptLike {
  id?: string;
  role: string;
  text: string;
}

export type QuoteMarkStatus = "linked" | "found" | "not_found" | "empty";
export interface QuoteMark {
  status: QuoteMarkStatus;
  /** 在对话里是第几句（从 1 数，含双方） */
  messageIndex?: number;
}

/** 比对原话时忽略空白、引号和常见标点，学生少抄一个逗号不算编造。 */
export function normalizeQuote(s: string): string {
  return String(s ?? "").replace(/[\s"'“”‘’「」『』《》,，。.!！?？、;；:：…—\-~～()（）]/g, "");
}

/**
 * 保留句子编号，但客户对卡片本身的回应不算对话里的原话证据（否则学生发卡后就能引用客户对卡片的话）。
 * 哪些是对卡片的回应：交卷时由系统凭证认出（cardReplies，对话里的位置），再加上卡片自己记的发送记录；
 * 学生改发送记录只能多排除、不能少排除。
 */
export function interviewTurns<T extends TranscriptLike>(messages: T[], sends: SpendingCardAnswer["sends"], cardReplies: readonly number[] = []) {
  const responses = new Set(sends.flatMap((s) => (s.messageId ? [s.messageId] : [])));
  const verified = new Set(cardReplies);
  return messages.map((m, i) => ((m.id && responses.has(m.id)) || verified.has(i) ? { ...m, role: "event" } : m));
}

export function checkQuote(item: Pick<SpendingCardItemAnswer, "quote" | "quoteMessageId">, transcript: TranscriptLike[]): QuoteMark {
  const q = normalizeQuote(item.quote);
  if (!q) return { status: "empty" };
  // 只有一个字的引用要整句相同才算找到（一个「好」字到处都有）
  const matches = (text: string) => normalizeQuote(text) === q || (Array.from(q).length >= 2 && normalizeQuote(text).includes(q));
  if (item.quoteMessageId) {
    const idx = transcript.findIndex((m) => m.id === item.quoteMessageId);
    const m = transcript[idx];
    if (m && m.role === "ai" && matches(m.text)) return { status: "linked", messageIndex: idx + 1 };
  }
  const idx = transcript.findIndex((m) => m.role === "ai" && matches(m.text));
  return idx === -1 ? { status: "not_found" } : { status: "found", messageIndex: idx + 1 };
}

export interface SpendingCardCheck {
  items: Array<{ saved: NumberMark; quote: QuoteMark; skipped?: SkippedRow }>;
  summary: { saved: NumberMark; surplus: NumberMark; rate: NumberMark; gap: NumberMark };
  /** 算错的格子数 */
  wrongCount: number;
  /** 学生自己写、对话里找不到原句的「客户原话」数（允许，只是给老师的信息，不算问题） */
  quoteMissingCount: number;
}

export function checkSpendingCard(
  config: SpendingCardConfig,
  answer: SpendingCardAnswer,
  transcript: TranscriptLike[],
  cardReplies: readonly number[] = [],
): SpendingCardCheck {
  const exp = expectedSpending(config, answer);
  const interview = interviewTurns(transcript, answer.sends, cardReplies);
  const items = answer.items.map((it, i) => ({
    ...(exp.skipped[i] && { skipped: exp.skipped[i] }),
    saved: markNumber(it.saved, exp.savedEach[i]),
    quote: checkQuote(it, interview),
  }));
  const summary = {
    saved: markNumber(answer.summary.saved, exp.saved),
    surplus: markNumber(answer.summary.surplus, exp.surplus),
    rate: markNumber(answer.summary.rate, exp.rate),
    gap: markNumber(answer.summary.gap, exp.gap),
  };
  const marks = [...items.map((x) => x.saved), ...Object.values(summary)];
  return {
    items,
    summary,
    wrongCount: marks.filter((m) => m.status === "wrong").length,
    quoteMissingCount: items.filter((x) => x.quote.status === "not_found").length,
  };
}

export function formatMoney(n: number): string {
  if (!Number.isFinite(n)) return "—";
  return Number.isInteger(n) ? n.toLocaleString("en-US") : n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

export function formatRate(n: number): string {
  return Number.isFinite(n) ? `${(Math.round(n * 100) / 100).toString()}%` : "—";
}

function clip(s: string, max: number): string {
  const t = String(s ?? "").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** 把学生的卡片写成一段给 AI 客户看的文字（发给客户确认时用）。只用学生填的内容。 */
export function renderCardForClient(config: SpendingCardConfig, answer: SpendingCardAnswer): string {
  const v = (s: string) => clip(s, 20) || "（没填）";
  const lines = [
    "消费优化卡（理财经理请你确认）:",
    `月收入 ${formatMoney(config.monthlyIncome)} 元；原月支出 ${formatMoney(config.monthlyExpense)} 元；原月结余 ${formatMoney(
      config.monthlyIncome - config.monthlyExpense,
    )} 元；目标月结余 ${formatMoney(config.targetSurplus)} 元`,
  ];
  answer.items.forEach((it, i) => {
    lines.push(`${String(i + 1).padStart(2, "0")} ${clip(it.category, 40) || "（没填类别）"}：每月 ${v(it.original)} 元 → ${v(it.adjusted)} 元（省 ${v(it.saved)} 元）`);
    // 原话可能是学生自己写的，不说成「你说过的话」，免得客户纠结有没有说过
    if (it.quote.trim()) lines.push(`  理财经理记下的你的话：${clip(it.quote, 200)}`);
    if (it.motive.trim()) lines.push(`  理财经理理解的动机与需要：${clip(it.motive, 300)}`);
    if (it.method.trim()) lines.push(`  调整做法：${clip(it.method, 300)}`);
  });
  const s = answer.summary;
  lines.push(`每月节省 ${v(s.saved)} 元；月结余 ${v(s.surplus)} 元；结余率 ${v(s.rate)}；目标缺口 ${v(s.gap)} 元`);
  return lines.join("\n");
}

export interface StoredSpendingCard {
  config: SpendingCardConfig;
  answer: SpendingCardAnswer;
  /** 服务端提交时算的核对结果；学生在公布前拿到的是 null */
  check: SpendingCardCheck | null;
}

/** 读 SimulationSubmission.studentCard（提交时存的设置 + 填写内容 + 核对结果）。 */
export function parseStoredSpendingCard(raw: unknown): StoredSpendingCard | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const config = parseSpendingCardConfig(r.config);
  const answer = spendingCardAnswerSchema.safeParse(r.answer);
  if (!config || !answer.success) return null;
  const check = r.check && typeof r.check === "object" ? (r.check as SpendingCardCheck) : null;
  return { config, answer: answer.data, check };
}

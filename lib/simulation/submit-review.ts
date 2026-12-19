// 模拟对话「交卷预览」页用到的摘要：只读学生当前的草稿，不改任何内容、不发请求。
// 轮次 = 学生发出的消息数（和对话页顶栏的「N 轮」同一口径）。

import { spendingCardAnswerSchema } from "@/lib/student-card/spending";
import { assetAllocationSchema } from "@/lib/validators/submission.schema";

export interface ReviewMessage {
  id: string;
  role: "student" | "ai";
  text: string;
  timestamp: string;
}

export interface ReviewTurn<M extends ReviewMessage = ReviewMessage> {
  /** 第几轮（从 1 数起） */
  turn: number;
  message: M;
}

export interface SubmitReviewSummary<M extends ReviewMessage = ReviewMessage> {
  /** 实际轮次：学生发出的消息数 */
  turns: number;
  /** 对话里的全部消息（含客户开场白） */
  messageCount: number;
  /** 最近两次回答，按时间先后 */
  recentAnswers: Array<ReviewTurn<M>>;
  /** 客户最后说的一句（没有就是 null） */
  lastClientMessage: M | null;
  /** 客户最后一句在学生最后一次回答之后：客户还在等回复 */
  clientWaiting: boolean;
}

/** 空消息（流式回复失败后被删掉之前的占位）不算 */
export function buildSubmitReview<M extends ReviewMessage>(messages: readonly M[]): SubmitReviewSummary<M> {
  const real = messages.filter((m) => m.text.trim().length > 0);
  const answers: Array<ReviewTurn<M>> = [];
  let lastStudentIndex = -1;
  let lastClientIndex = -1;
  real.forEach((m, i) => {
    if (m.role === "student") {
      answers.push({ turn: answers.length + 1, message: m });
      lastStudentIndex = i;
    } else {
      lastClientIndex = i;
    }
  });
  return {
    turns: answers.length,
    messageCount: real.length,
    recentAnswers: answers.slice(-2),
    lastClientMessage: lastClientIndex >= 0 ? real[lastClientIndex] : null,
    clientWaiting: lastClientIndex > lastStudentIndex && lastStudentIndex >= 0,
  };
}

export interface AttemptStatus {
  /** 已交过几次（不含这次） */
  used: number;
  /** 最多可交几次；null 为不限 */
  allowed: number | null;
  /** 次数已用完：这次确认会被服务器拒绝 */
  exhausted: boolean;
  /** 给学生看的一句话 */
  label: string;
}

/** 交卷预览里的「提交次数」：确认前只是看，不消耗次数 */
export function describeAttempts(used: number | null, allowed: number | null | undefined): AttemptStatus | null {
  if (used === null) return null;
  const max = allowed && allowed > 0 ? allowed : null;
  if (max === null) {
    return { used, allowed: null, exhausted: false, label: used > 0 ? `已交过 ${used} 次，不限次数` : "还没交过，不限次数" };
  }
  if (used >= max) {
    return { used, allowed: max, exhausted: true, label: `${max} 次提交机会已用完，不能再交` };
  }
  return { used, allowed: max, exhausted: false, label: `确认后算第 ${used + 1} 次提交，最多 ${max} 次` };
}

/** 资产配置每一组的合计，交卷预览里提示哪组没配满 100% */
export function allocationTotals(sections: ReadonlyArray<{ label: string; items: ReadonlyArray<{ label: string; value: number }> }>) {
  return sections.map((s) => {
    const total = s.items.reduce((sum, it) => sum + it.value, 0);
    return { label: s.label, total, balanced: total === 100 };
  });
}

/** 当前配置和最后一次发给客户的那版是否一样（不一样就提示「还没发给客户」） */
export function allocationMatchesLastSent(
  sections: ReadonlyArray<{ items: ReadonlyArray<{ label: string; value: number }> }>,
  lastSent: ReadonlyArray<{ label: string; value: number }> | undefined,
): boolean | null {
  if (!lastSent) return null;
  const flat = sections.flatMap((s) => s.items.map((it) => ({ label: it.label, value: it.value })));
  if (flat.length !== lastSent.length) return false;
  return flat.every((it, i) => it.label === lastSent[i].label && it.value === lastSent[i].value);
}

// ---- 交卷回执核对（回执丢失后找回、改过之后不冒认） ----

/** 进预览页时对服务器的核对结果（预览页按它决定「确认交卷」能不能点、说什么） */
export type ReviewCheck =
  | { state: "checking" }
  | { state: "ready"; used: number; latest: { submittedAt: string; messageCount: number | null } | null }
  /** 上一次交卷刚发出、服务器还没查到，内容又变了：等一会儿再核对 */
  | { state: "in_flight" }
  /** 服务器已收到这一版：正在取回原回执（不算新的一次） */
  | { state: "recovering" }
  /** 服务器已收到这一版，取回回执没成功：再点只会取回原回执 */
  | { state: "accepted" }
  /** 读不到服务器：次数以交卷时为准 */
  | { state: "unavailable" }
  /** 这一版是同一账号另一个还开着的页面交的（或正在交）：这里不用它的编号、不清它的记录，也不再交这一版 */
  | { state: "elsewhere" };

/** 发出交卷请求时记下的那一版：请求编号 + 内容指纹 + 消息条数 + 发出时间 */
export interface SentSubmission {
  requestId: string;
  fingerprint: string;
  messageCount: number;
  sentAt: number;
  /**
   * 这个编号是旧版页面留下的、发出时服务器上还查不到：服务器按编号可能收下的是旧版那份内容，
   * 所以回执丢了也不能拿本机指纹当证据，一直要拿服务器上这个编号实际存下的内容核对，核对完才去掉。
   */
  verifyServerContent?: boolean;
}

// 每个标签页一条记录（键带标签页编号）：各写各的，别的标签页的记录只在那个标签页关掉后才接手或清
const sentPrefix = (userId: string, instanceId: string) => `finsim_sim_sent_${userId}_${instanceId}:`;

function parseSent(raw: string | null): SentSubmission | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<SentSubmission>;
    if (typeof v.requestId !== "string" || typeof v.fingerprint !== "string" || typeof v.messageCount !== "number" || typeof v.sentAt !== "number") return null;
    return {
      requestId: v.requestId,
      fingerprint: v.fingerprint,
      messageCount: v.messageCount,
      sentAt: v.sentAt,
      ...(v.verifyServerContent === true ? { verifyServerContent: true } : {}),
    };
  } catch {
    return null;
  }
}

/** 本机这个任务所有标签页的待核对记录 */
export function readSentSubmissions(userId: string, instanceId: string): Array<{ tab: string; sent: SentSubmission }> {
  const prefix = sentPrefix(userId, instanceId);
  const out: Array<{ tab: string; sent: SentSubmission }> = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || !key.startsWith(prefix)) continue;
    const sent = parseSent(localStorage.getItem(key));
    if (sent) out.push({ tab: key.slice(prefix.length), sent });
  }
  return out;
}

export function writeSentSubmission(userId: string, instanceId: string, tab: string, sent: SentSubmission) {
  localStorage.setItem(sentPrefix(userId, instanceId) + tab, JSON.stringify(sent));
}

/** 只在这条记录还是这个编号时才删（期间被重写成别的编号就不动） */
export function removeSentSubmission(userId: string, instanceId: string, tab: string, requestId: string) {
  const key = sentPrefix(userId, instanceId) + tab;
  if (parseSent(localStorage.getItem(key))?.requestId === requestId) localStorage.removeItem(key);
}

/** 键按字母排好再转成字符串：本机和服务器存回来的同一份数据，键的先后不同也算一样 */
function stableJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableJson);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
        .sort()
        .map((k) => [k, stableJson((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

/** 按服务器收卷时同样的规则整理一遍（多余的字段去掉、缺的补默认值）；整理不了就原样比 */
function asSubmitted(schema: { safeParse: (v: unknown) => { success: boolean; data?: unknown } }, value: unknown): unknown {
  if (value == null) return null;
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : value;
}

/**
 * 只看真正会交上去的内容：非空消息的角色和文字、配置、作答卡。
 * 本机草稿和服务器存下的那份用同一口径：都按收卷规则整理配置和作答卡再比，键的先后不算。
 */
export function submissionFingerprint(input: {
  transcript: ReadonlyArray<{ role: string; text: string }>;
  assets?: unknown;
  card?: unknown;
}): string {
  const body = JSON.stringify({
    t: input.transcript
      .filter((m) => typeof m?.text === "string" && m.text.trim().length > 0)
      .map((m) => [m.role, m.text]),
    a: stableJson(asSubmitted(assetAllocationSchema, input.assets)),
    c: stableJson(asSubmitted(spendingCardAnswerSchema, input.card)),
  });
  // FNV-1a 32 位，加上长度，足够分辨「同一版」和「改过」
  let h = 0x811c9dc5;
  for (let i = 0; i < body.length; i++) {
    h ^= body.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${body.length}:${h.toString(16)}`;
}

/** 学生自己这个任务的一份提交（GET /api/submissions 的 items 里用得到的字段） */
export interface OwnSubmissionRow {
  requestId?: string | null;
  submittedAt?: string | null;
  simulationSubmission?: { transcript?: unknown; assets?: unknown; studentCard?: unknown } | null;
}

/**
 * 服务器上这份提交的内容指纹（和本机 submissionFingerprint 同一口径）；读不到对话记录就是 null（核实不了）。
 * 服务器存作答卡时外面包了一层（模板、核对结果等），学生交的内容在 answer 里。
 */
export function rowFingerprint(row: OwnSubmissionRow | null | undefined): string | null {
  const sim = row?.simulationSubmission;
  if (!sim || !Array.isArray(sim.transcript)) return null;
  const stored = sim.studentCard;
  const card = stored && typeof stored === "object" && "answer" in stored ? (stored as { answer?: unknown }).answer : stored;
  return submissionFingerprint({
    transcript: sim.transcript as Array<{ role: string; text: string }>,
    assets: sim.assets ?? null,
    card: card ?? null,
  });
}

/** 服务器上这份提交实际有几条消息（读不到就是 null） */
export function submittedMessageCount(row: OwnSubmissionRow | null | undefined): number | null {
  const transcript = row?.simulationSubmission?.transcript;
  if (!Array.isArray(transcript)) return null;
  return transcript.filter((m) => typeof (m as { text?: unknown })?.text === "string" && ((m as { text: string }).text.trim().length > 0)).length;
}

/** 交卷前本机的待核对情况（在发任何请求、等任何回应之前读好，之后只用这一份） */
export interface PendingSubmissions {
  /** 这个标签页自己的记录 */
  mine: SentSubmission | null;
  /** 已经关掉的标签页留下的记录：可以接着核对、找回或作废 */
  orphans: Array<{ tab: string; sent: SentSubmission }>;
  /** 同一账号还开着的其他标签页的记录：只看，不用它们的编号、不清 */
  others: SentSubmission[];
  /** 旧版页面留下的提交编号（不知道交的是哪一版） */
  legacyRequestId: string | null;
}

export type SubmitAction =
  /** 服务器已按这个编号收下了现在这一版：用这个编号再发一次只取回原回执，不多算 */
  | { kind: "recover"; requestId: string }
  /** 服务器上已有一份和现在一模一样的提交，没有哪条待核对记录指着它：确认只取回那份回执，不多算 */
  | { kind: "already"; requestId: string }
  /**
   * 用这个编号发过、服务器还查不到：沿用同一编号再发（服务器按编号只认一份）。
   * verifyServerContent：这个编号交的是哪一版本机说不准（旧版页面留下的），收到回执后要拿服务器上的内容核对
   */
  | { kind: "resend"; requestId: string; verifyServerContent: boolean }
  /** 刚发出的另一版还没查到：先等一会儿再交，免得两次都算 */
  | { kind: "in_flight" }
  /** 这一版是另一个还开着的标签页交的（或正在交）：这里不交 */
  | { kind: "elsewhere" }
  /** 没有待核对的：学生确认就按正常次数规则交一份新的 */
  | { kind: "new" };

export interface SubmitPlan {
  action: SubmitAction;
  /** 核对清楚、可以作废的编号（只会是自己的、已关掉标签页的或旧版页面的） */
  retire: string[];
  /** 服务器收下的是之前那一版（最近的一份）：告诉学生哪一版算数，改动留在草稿里 */
  earlier: { submittedAt: string; messageCount: number | null } | null;
}

/** 刚发出的请求可能还在服务器上处理：这段时间内找不到也先别换编号 */
export const SENT_IN_FLIGHT_MS = 90_000;

/**
 * 交卷（或进预览页自动核对）时决定用哪个编号、做什么。纯判断，不改本机存储。
 * pending 是在请求服务器之前读好的；submissions 是学生自己这个任务的提交（GET /api/submissions 的 items）。
 * 规则：只用自己的、已关掉标签页的或旧版页面的编号；另一个还开着的标签页的编号和记录不用、不清；
 * 服务器上已经有同一版就不再多算一次；只有学生确认交和服务器上不同的一版才算新的一次。
 */
export function planSubmit(args: {
  fingerprint: string;
  pending: PendingSubmissions;
  submissions: ReadonlyArray<OwnSubmissionRow>;
  now: number;
}): SubmitPlan {
  const { fingerprint, pending, submissions, now } = args;
  const byId = new Map<string, OwnSubmissionRow>();
  for (const row of submissions) if (row.requestId) byId.set(row.requestId, row);

  type Candidate = { requestId: string; fingerprint: string | null; messageCount: number | null; sentAt: number | null; verify: boolean };
  const candidates: Candidate[] = [];
  const add = (c: Candidate) => {
    if (!candidates.some((x) => x.requestId === c.requestId)) candidates.push(c);
  };
  const fromSent = (s: SentSubmission): Candidate => ({
    requestId: s.requestId,
    fingerprint: s.fingerprint,
    messageCount: s.messageCount,
    sentAt: s.sentAt,
    verify: s.verifyServerContent === true,
  });
  if (pending.mine) add(fromSent(pending.mine));
  for (const o of pending.orphans) add(fromSent(o.sent));
  if (pending.legacyRequestId) add({ requestId: pending.legacyRequestId, fingerprint: null, messageCount: null, sentAt: null, verify: true });

  const retire: string[] = [];
  let earlier: SubmitPlan["earlier"] = null;
  const plan = (action: SubmitAction): SubmitPlan => ({ action, retire, earlier });

  // 服务器已经按编号收下的：是现在这一版就找回；是之前那一版就作废这个编号、告诉学生
  let recover: string | null = null;
  const notOnServer: Candidate[] = [];
  for (const c of candidates) {
    const row = byId.get(c.requestId);
    if (!row) {
      notOnServer.push(c);
      continue;
    }
    // 编号是这个页面为这一版新建的：收下的就是记录里那一版；旧编号只认服务器上实际存下的内容（读不到就当作之前那一版）
    const landed = c.verify ? rowFingerprint(row) : c.fingerprint;
    if (landed === fingerprint) {
      recover ??= c.requestId;
      continue;
    }
    retire.push(c.requestId);
    const submittedAt = row.submittedAt ?? new Date(c.sentAt ?? now).toISOString();
    if (!earlier || submittedAt > earlier.submittedAt) {
      earlier = { submittedAt, messageCount: submittedMessageCount(row) ?? c.messageCount };
    }
  }
  if (recover) return plan({ kind: "recover", requestId: recover });

  // 这一版是另一个还开着的标签页交的（服务器上已有，或还在路上）：不用它的编号，也不再交一份
  const elsewhere = pending.others.some((o) => {
    const row = byId.get(o.requestId);
    if (!row) return o.fingerprint === fingerprint;
    return (o.verifyServerContent ? rowFingerprint(row) : o.fingerprint) === fingerprint;
  });
  if (elsewhere) return plan({ kind: "elsewhere" });

  // 服务器上已有一模一样的一份（交它的页面已经收到回执、清了记录）：再确认只取回那份
  const same = submissions.find((row) => row.requestId && rowFingerprint(row) === fingerprint);
  if (same?.requestId) return plan({ kind: "already", requestId: same.requestId });

  // 还没在服务器上的：自己的先，再是已关掉标签页的，最后是旧版页面的
  for (const c of notOnServer) {
    if (c.verify) return plan({ kind: "resend", requestId: c.requestId, verifyServerContent: true });
    if (c.fingerprint === fingerprint) return plan({ kind: "resend", requestId: c.requestId, verifyServerContent: false });
    if (c.sentAt !== null && now - c.sentAt < SENT_IN_FLIGHT_MS) return plan({ kind: "in_flight" });
    // 改过的那一版发出很久仍没查到：当作没交上去，这个编号作废
    retire.push(c.requestId);
  }
  return plan({ kind: "new" });
}

/** 读不到服务器时：还有没核对清楚的待交记录，就不能当作没交过而新建编号 */
export function hasUnsettled(pending: PendingSubmissions, fingerprint: string): boolean {
  return !!pending.mine || pending.orphans.length > 0 || !!pending.legacyRequestId || pending.others.some((o) => o.fingerprint === fingerprint);
}

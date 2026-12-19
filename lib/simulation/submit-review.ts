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
  | { state: "unavailable" };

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

const sentKey = (userId: string, instanceId: string) => `finsim_sim_sent_${userId}_${instanceId}`;

export function readSentSubmission(userId: string, instanceId: string): SentSubmission | null {
  try {
    const raw = localStorage.getItem(sentKey(userId, instanceId));
    if (!raw) return null;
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

export function writeSentSubmission(userId: string, instanceId: string, sent: SentSubmission) {
  localStorage.setItem(sentKey(userId, instanceId), JSON.stringify(sent));
}

export function clearSentSubmission(userId: string, instanceId: string) {
  localStorage.removeItem(sentKey(userId, instanceId));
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

/** 刚发出的请求可能还在服务器上处理：这段时间内找不到也先别换编号 */
export const SENT_IN_FLIGHT_MS = 90_000;

export type SentReconcile =
  /** 没有待确认的请求，按正常次数规则交卷 */
  | { kind: "none" }
  /** 服务器已收到这一版，而且内容没改过：沿用原编号再发一次只会取回原回执，不多算 */
  | { kind: "same_version_accepted" }
  /** 服务器收到的是之前那一版，之后又改过：改动保留，原编号作废，这一版要交得再确认一次（算新的一次） */
  | { kind: "other_version_accepted"; submittedAt: string; messageCount: number | null }
  /** 刚发出、服务器还没查到，内容又变了：先等一会儿再交，免得两次都算 */
  | { kind: "in_flight" }
  /**
   * 旧版页面留下的提交编号（没有版本记录），服务器上还查不到：核实不了它有没有在路上。
   * 下次确认沿用这个编号（服务器按编号只认一份，不会多算），收到回执后再拿服务器上的内容核对是哪一版。
   */
  | { kind: "legacy_unconfirmed" };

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

/**
 * 核对上一次没收到回执的交卷。submissions 是学生自己这个任务的提交（GET /api/submissions 的 items）。
 * 只判断，不改本机存储；调用方按结果处理。
 */
export function reconcileSentSubmission(args: {
  sent: SentSubmission | null;
  currentFingerprint: string;
  submissions: ReadonlyArray<OwnSubmissionRow>;
  now: number;
  /** 旧版页面留下的提交编号（本机没有版本记录时才看） */
  legacyRequestId?: string | null;
}): SentReconcile {
  const { sent, currentFingerprint, submissions, now } = args;
  // 旧编号（本机没有版本记录，或记录标着还要核对服务器内容）：只认服务器上这个编号实际存下的内容，不拿本机指纹当证据
  if (!sent || sent.verifyServerContent) {
    const legacyRequestId = sent ? sent.requestId : args.legacyRequestId;
    if (!legacyRequestId) return { kind: "none" };
    const hit = submissions.find((s) => s.requestId === legacyRequestId);
    if (!hit) return { kind: "legacy_unconfirmed" };
    // 服务器收下的内容和现在的草稿一模一样才算同一版；对不上或核实不了，都当作交的是之前那一版，改动保留
    if (rowFingerprint(hit) === currentFingerprint) return { kind: "same_version_accepted" };
    return {
      kind: "other_version_accepted",
      submittedAt: hit.submittedAt ?? new Date(now).toISOString(),
      messageCount: submittedMessageCount(hit),
    };
  }
  const hit = submissions.find((s) => s.requestId === sent.requestId);
  if (hit) {
    if (currentFingerprint === sent.fingerprint) return { kind: "same_version_accepted" };
    return {
      kind: "other_version_accepted",
      submittedAt: hit.submittedAt ?? new Date(sent.sentAt).toISOString(),
      messageCount: submittedMessageCount(hit) ?? sent.messageCount,
    };
  }
  if (currentFingerprint === sent.fingerprint) return { kind: "none" };
  if (now - sent.sentAt < SENT_IN_FLIGHT_MS) return { kind: "in_flight" };
  return { kind: "none" };
}

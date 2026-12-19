// 模拟对话「交卷预览」页用到的摘要：只读学生当前的草稿，不改任何内容、不发请求。
// 轮次 = 学生发出的消息数（和对话页顶栏的「N 轮」同一口径）。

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
}

const sentKey = (userId: string, instanceId: string) => `finsim_sim_sent_${userId}_${instanceId}`;

export function readSentSubmission(userId: string, instanceId: string): SentSubmission | null {
  try {
    const raw = localStorage.getItem(sentKey(userId, instanceId));
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<SentSubmission>;
    if (typeof v.requestId !== "string" || typeof v.fingerprint !== "string" || typeof v.messageCount !== "number" || typeof v.sentAt !== "number") return null;
    return v as SentSubmission;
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

/** 只看真正会交上去的内容：非空消息的角色和文字、配置、作答卡 */
export function submissionFingerprint(input: {
  transcript: ReadonlyArray<{ role: string; text: string }>;
  assets?: unknown;
  card?: unknown;
}): string {
  const body = JSON.stringify({
    t: input.transcript.filter((m) => m.text.trim().length > 0).map((m) => [m.role, m.text]),
    a: input.assets ?? null,
    c: input.card ?? null,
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
  | { kind: "other_version_accepted"; submittedAt: string; messageCount: number }
  /** 刚发出、服务器还没查到，内容又变了：先等一会儿再交，免得两次都算 */
  | { kind: "in_flight" };

/** 学生自己这个任务的一份提交（GET /api/submissions 的 items 里用得到的字段） */
export interface OwnSubmissionRow {
  requestId?: string | null;
  submittedAt?: string | null;
  simulationSubmission?: { transcript?: unknown } | null;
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
}): SentReconcile {
  const { sent, currentFingerprint, submissions, now } = args;
  if (!sent) return { kind: "none" };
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

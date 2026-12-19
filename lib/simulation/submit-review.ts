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

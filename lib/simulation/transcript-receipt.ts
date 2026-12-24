import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { resolveAuthSecret } from "@/lib/auth/secret";

/**
 * 模拟对话的「系统凭证」：服务器每生成一条客户回复，就对「这名学生、这个任务、
 * 回复之前的整段对话 + 这条回复」签一个凭证，随回复发给浏览器。交卷时逐条核对，
 * 客户的话被改过、凭空加出来、或前面学生的话被改过，凭证都对不上。
 * 对不上的作答不自动出分，转老师复核（Submission.reviewReason）。
 */
export type ReceiptBinding = { taskInstanceId: string; studentId: string };
export type ReceiptTurn = { role: string; text: string; receipt?: string };
/** card：客户对学生发来的作答卡的回应（凭证里带上这一点，交卷时由服务器认出来，不靠前端报） */
export type ReplyKind = "reply" | "card";
/** cardReplies：凭证认出的「客户对卡片的回应」在对话里的位置（从 0 数） */
export type TranscriptCheck = { ok: true; cardReplies: number[] } | { ok: false; reason: string; cardReplies: number[] };

function receiptKey(secret: string) {
  return createHmac("sha256", secret).update("finsim/simulation-receipt/v1").digest();
}

function conversationDigest(binding: ReceiptBinding, turns: ReceiptTurn[], kind: ReplyKind) {
  const hash = createHash("sha256").update(JSON.stringify(["simulation-receipt/v1", binding.taskInstanceId, binding.studentId]));
  for (const turn of turns) hash.update(JSON.stringify([turn.role, turn.text]));
  // 普通回复的凭证和原来一样（已经在进行的对话不受影响）；对卡片的回应另加一段，两种凭证互不通用
  if (kind === "card") hash.update(JSON.stringify(["kind", "card"]));
  return hash.digest();
}

export function signReply(
  binding: ReceiptBinding,
  previous: ReceiptTurn[],
  replyText: string,
  secret = resolveAuthSecret(),
  kind: ReplyKind = "reply",
): string | undefined {
  if (!secret) return undefined;
  const digest = conversationDigest(binding, [...previous, { role: "ai", text: replyText }], kind);
  return createHmac("sha256", receiptKey(secret)).update(digest).digest("hex");
}

function sameReceipt(expected: string, actual: string) {
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(actual, "hex");
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

/** 这个班用过的开场白：现在这句，加上老师改掉的那几句（改的时候记在班级那一份里） */
export function usedOpeningLines(config: { openingLine: string } | null | undefined): string[] {
  if (!config) return [];
  return [config.openingLine, ...((config as { previousOpeningLines?: string[] }).previousOpeningLines ?? [])];
}

/**
 * 核对交上来的整段对话。开场白（第一条、与这个班用过的某一句一致）不需要凭证。
 * 没有密钥（本地开发未配置）时不核对。
 */
export function checkTranscript(
  binding: ReceiptBinding,
  transcript: ReceiptTurn[],
  openingLines: readonly string[],
  secret = resolveAuthSecret(),
): TranscriptCheck {
  if (!secret) return { ok: true, cardReplies: [] };
  let missing = 0;
  let mismatched = 0;
  const cardReplies: number[] = [];
  transcript.forEach((turn, index) => {
    if (turn.role !== "ai") return;
    if (index === 0 && !turn.receipt && openingLines.includes(turn.text)) return;
    if (!turn.receipt) {
      missing++;
      return;
    }
    const previous = transcript.slice(0, index);
    const asReply = signReply(binding, previous, turn.text, secret, "reply");
    if (asReply && sameReceipt(asReply, turn.receipt)) return;
    const asCard = signReply(binding, previous, turn.text, secret, "card");
    if (asCard && sameReceipt(asCard, turn.receipt)) cardReplies.push(index);
    else mismatched++;
  });
  if (mismatched) return { ok: false, cardReplies, reason: `对话里有 ${mismatched} 处与系统记录不符（客户的话或之前的发言被改过），请核对对话后手动评分` };
  if (missing) return { ok: false, cardReplies, reason: `对话里有 ${missing} 条客户回复没有系统记录（可能是上线前开始的对话，也可能被改过），请核对对话后手动评分` };
  return { ok: true, cardReplies };
}

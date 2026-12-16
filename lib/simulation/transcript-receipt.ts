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
export type TranscriptCheck = { ok: true } | { ok: false; reason: string };

function receiptKey(secret: string) {
  return createHmac("sha256", secret).update("finsim/simulation-receipt/v1").digest();
}

function conversationDigest(binding: ReceiptBinding, turns: ReceiptTurn[]) {
  const hash = createHash("sha256").update(JSON.stringify(["simulation-receipt/v1", binding.taskInstanceId, binding.studentId]));
  for (const turn of turns) hash.update(JSON.stringify([turn.role, turn.text]));
  return hash.digest();
}

export function signReply(
  binding: ReceiptBinding,
  previous: ReceiptTurn[],
  replyText: string,
  secret = resolveAuthSecret(),
): string | undefined {
  if (!secret) return undefined;
  const digest = conversationDigest(binding, [...previous, { role: "ai", text: replyText }]);
  return createHmac("sha256", receiptKey(secret)).update(digest).digest("hex");
}

function sameReceipt(expected: string, actual: string) {
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(actual, "hex");
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

/**
 * 核对交上来的整段对话。开场白（第一条、与任务设置一致）不需要凭证。
 * 没有密钥（本地开发未配置）时不核对。
 */
export function checkTranscript(
  binding: ReceiptBinding,
  transcript: ReceiptTurn[],
  openingLine: string | null | undefined,
  secret = resolveAuthSecret(),
): TranscriptCheck {
  if (!secret) return { ok: true };
  let missing = 0;
  let mismatched = 0;
  transcript.forEach((turn, index) => {
    if (turn.role !== "ai") return;
    if (index === 0 && !turn.receipt && openingLine && turn.text === openingLine) return;
    if (!turn.receipt) {
      missing++;
      return;
    }
    const expected = signReply(binding, transcript.slice(0, index), turn.text, secret);
    if (!expected || !sameReceipt(expected, turn.receipt)) mismatched++;
  });
  if (mismatched) return { ok: false, reason: `对话里有 ${mismatched} 处与系统记录不符（客户的话或之前的发言被改过），请核对对话后手动评分` };
  if (missing) return { ok: false, reason: `对话里有 ${missing} 条客户回复没有系统记录（可能是上线前开始的对话，也可能被改过），请核对对话后手动评分` };
  return { ok: true };
}

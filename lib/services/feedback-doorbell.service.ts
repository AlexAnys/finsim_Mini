import { createHash } from "node:crypto";

/**
 * 反馈门铃：获准老师提交反馈后，改一下 GitHub 上的门铃议题正文；议题被改会触发
 * .github/workflows/feedback-doorbell.yml，叫醒自动跟进去走加密取件通道（feedback-inbox）取件。
 *
 * - 议题是公开的：正文只有「叮 + 时间」，不带反馈内容、老师身份或紧急程度。
 * - 没配钥匙（FEEDBACK_DOORBELL_GH_TOKEN）、门铃议题还没设、不是获准老师：什么都不做。
 * - 在响应之后跑、5 秒超时、从不抛错：门铃坏了不影响提交，每晚定时取件兜底。
 * - 钥匙只给 Issues 读写、只限本仓库，碰不到代码和流水线。
 */

export const FEEDBACK_DOORBELL_REPO = "AlexAnys/finsim_Mini";

/** 门铃议题编号（#84，带 feedback-doorbell 标签、已锁评论）。0 = 未接通。 */
export const FEEDBACK_DOORBELL_ISSUE = 84;

/**
 * 获准老师：站内登录账号去空格、小写后的 sha256。
 * 必须与 .github/workflows/feedback-inbox.yml 的 INBOX_TEACHERS 一致（.github/scripts/tests 有核对）。
 */
export const FEEDBACK_DOORBELL_TEACHERS: readonly string[] = [
  "7fef0bb79ef0ca2e72d932a0c7141d2bfcc5f35d6008c686eab80e0f91e80e86",
];

export const FEEDBACK_DOORBELL_TIMEOUT_MS = 5_000;

export type DoorbellResult = "rung" | "skipped" | "failed";

export interface DoorbellOptions {
  token?: string;
  issue?: number;
  teachers?: readonly string[];
  fetchImpl?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
}

export function accountFingerprint(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

export function doorbellBody(now: Date): string {
  return (
    `叮 ${now.toISOString()}\n\n` +
    "获准老师在网站提交反馈后，网站会自动改这里的时间，用来叫醒自动跟进去取件。" +
    "这里不含反馈内容，请不要在这里留言。"
  );
}

export async function ringFeedbackDoorbell(
  email: string | null | undefined,
  options: DoorbellOptions = {},
): Promise<DoorbellResult> {
  const token = options.token ?? process.env.FEEDBACK_DOORBELL_GH_TOKEN ?? "";
  const issue = options.issue ?? FEEDBACK_DOORBELL_ISSUE;
  const teachers = options.teachers ?? FEEDBACK_DOORBELL_TEACHERS;
  if (!token || !issue || !email) return "skipped";
  if (!teachers.includes(accountFingerprint(email))) return "skipped";

  const fetchImpl = options.fetchImpl ?? fetch;
  const now = (options.now ?? (() => new Date()))();
  try {
    const res = await fetchImpl(
      `https://api.github.com/repos/${FEEDBACK_DOORBELL_REPO}/issues/${issue}`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "Content-Type": "application/json",
          "User-Agent": "finsim-feedback-doorbell",
        },
        body: JSON.stringify({ body: doorbellBody(now) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? FEEDBACK_DOORBELL_TIMEOUT_MS),
      },
    );
    if (!res.ok) {
      console.warn(`[feedback-doorbell] GitHub 返回 ${res.status}，门铃没响；每晚取件会兜底`);
      return "failed";
    }
    return "rung";
  } catch (err) {
    // 只记错误类型，不记消息原文（可能带请求细节）
    const kind = err instanceof Error ? err.name : "unknown";
    console.warn(`[feedback-doorbell] 门铃没响（${kind}）；每晚取件会兜底`);
    return "failed";
  }
}

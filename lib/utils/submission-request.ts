const keyFor = (userId: string, instanceId: string) => `finsim_submission_request_${userId}_${instanceId}`;
/** Retain through a lost response; clear only after a confirmed successful submit. */
export function submissionRequestId(userId: string, instanceId: string): string {
  const key = keyFor(userId, instanceId);
  const existing = localStorage.getItem(key);
  if (existing) return existing;
  const id = crypto.randomUUID();
  localStorage.setItem(key, id);
  return id;
}
/** 只看本机有没有一个还没确认的提交编号，不新建（旧版页面留下的也算） */
export function peekSubmissionRequestId(userId: string, instanceId: string): string | null {
  return localStorage.getItem(keyFor(userId, instanceId));
}
export function finishSubmissionRequest(userId: string, instanceId: string) {
  localStorage.removeItem(keyFor(userId, instanceId));
}

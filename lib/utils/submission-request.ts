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
/**
 * 上一次交卷其实成功了、只是回执没收到：本机还留着那次的编号、草稿和剩余时间。
 * 服务器说最近收下的就是这个编号时全部清掉，不然「再做一次」打开的是旧答案，
 * 改完再交又会因为编号相同取回原来那份，新写的内容悄悄丢了。
 */
export function forgetAcceptedSubmission(userId: string, instanceId: string, acceptedRequestId: string | null | undefined) {
  if (!acceptedRequestId || peekSubmissionRequestId(userId, instanceId) !== acceptedRequestId) return;
  finishSubmissionRequest(userId, instanceId);
  for (const key of [`finsim_quiz_draft_${userId}_live_${instanceId}`, `finsim_subj_draft_${userId}_live_${instanceId}`, `finsim_quiz_attempt_${userId}_${instanceId}`]) localStorage.removeItem(key);
}
/**
 * 交卷被拒时要抛的错误。编号对应的那份已被老师删掉（多半是让学生重做）时先让页面忘掉这个编号，
 * 不然回执丢过的浏览器会一直拿旧编号交，刷新多少次都交不上。其他失败保留编号，再交只会取回原来那份。
 */
export function submissionRefusal(body: { error?: { code?: string; message?: string } } | null, forget: () => void): Error {
  if (body?.error?.code === "SUBMISSION_REQUEST_CONFLICT") forget();
  return new Error(body?.error?.message || "提交失败");
}

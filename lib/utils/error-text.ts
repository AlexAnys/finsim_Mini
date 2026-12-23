/**
 * 出错时给人看的话。断网时浏览器给的是英文（Failed to fetch、Load failed 等），学生和老师看不懂，换成中文；
 * 其他错误用自己写的说明，没有就用 fallback。
 */
export function errorText(err: unknown, fallback: string): string {
  if (!(err instanceof Error) || !err.message) return fallback;
  if (/failed to fetch|load failed|networkerror|network error|err_internet|the internet connection/i.test(err.message)) return "网络没连上，请检查后再试";
  return err.message;
}

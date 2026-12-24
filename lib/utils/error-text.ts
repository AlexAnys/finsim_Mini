/**
 * 出错时给人看的话。断网时浏览器给的是英文（Failed to fetch、Load failed 等），学生和老师看不懂，换成中文；
 * 其他错误用自己写的说明，没有就用 fallback。
 */
export function errorText(err: unknown, fallback: string): string {
  if (!(err instanceof Error) || !err.message) return fallback;
  if (/failed to fetch|load failed|networkerror|network (error|connection)|err_internet|internet connection|request timed out|could not connect/i.test(err.message)) return "网络没连上，请检查后再试";
  // 网站正在更新时，服务器可能回一张网页而不是数据，读的时候报 Unexpected token …（苹果浏览器抛的不是 SyntaxError 类，只有名字一样）
  if (err.name === "SyntaxError") return fallback;
  return err.message;
}

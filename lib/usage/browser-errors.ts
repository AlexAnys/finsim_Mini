/**
 * 浏览器能报来的错误类型。只认这几种：名字会写进公开的问题单，不能让人随便填。
 * 认不出的一律记成 Error。
 */
export const BROWSER_ERRORS = [
  "Error", "TypeError", "ReferenceError", "RangeError", "SyntaxError", "URIError", "DOMException", "SecurityError",
  "InvalidStateError", "NotFoundError", "NotAllowedError", "NotSupportedError", "DataCloneError", "HierarchyRequestError", "QuotaExceededError",
] as const;
export type BrowserError = (typeof BROWSER_ERRORS)[number];

export function browserError(name: string): BrowserError {
  return (BROWSER_ERRORS as readonly string[]).includes(name) ? (name as BrowserError) : "Error";
}

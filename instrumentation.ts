import type { Instrumentation } from "next";

/**
 * 没被接住的服务器错误（渲染页面出错、接口里漏接的错误）都会到这里，Next.js 自己只打一行日志。
 * 已经用 handleServiceError 接住的接口错误不会重复到这里。
 */
export const onRequestError: Instrumentation.onRequestError = async (error, _request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { recordRequestError } = await import("@/lib/services/request-error");
  await recordRequestError(error, context);
};

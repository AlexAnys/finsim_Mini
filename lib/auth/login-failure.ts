import { recordServerFailure } from "@/lib/services/server-failure-log";

/**
 * NextAuth 报的错里，哪些说明登录坏了：登录过程自己出错，或者数据库读不到。密码错误、过期的登录状态都是正常的。
 * 认 type，不认 name：生产构建会把类名压缩成一个字母，name 就不是 CallbackRouteError 了。
 */
export function recordLoginFailure(error: Error) {
  const cause = (error.cause as { err?: unknown } | undefined)?.err ?? error;
  const database = cause instanceof Error && /^P\d{4}$|^PrismaClient/.test(String((cause as { code?: unknown }).code ?? cause.name));
  if ((error as { type?: unknown }).type === "CallbackRouteError" || database) recordServerFailure(cause, { feature: "login" }, LOGIN_ROUTE);
}

const LOGIN_ROUTE = "at /app/api/auth/[...nextauth]/route.ts";

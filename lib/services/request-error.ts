import { ownerOfApi, ownerOfPage } from "@/lib/features/api-owners";
import { failureCode, placeOf, recordFailure } from "@/lib/services/server-failure-log";

/** Next.js 给的是文件路径（/app/(student)/sim/[id]/page），去掉分组和文件名就是登记用的地址 */
export function routeOfFile(routePath: string): string {
  const parts = routePath
    .replace(/^\/?app(?=\/)/, "")
    .split("/")
    .filter((part) => part && !/^\(.*\)$/.test(part) && !/^(page|route|layout|error|not-found)$/.test(part));
  return `/${parts.join("/")}`;
}

/** 关掉页面、跳转、404 都不是坏了 */
function ordinary(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const digest = (error as { digest?: unknown }).digest;
  if (typeof digest === "string" && digest.startsWith("NEXT_")) return true;
  return error.name === "AbortError" || error.name === "ResponseAborted" || /^(aborted|The operation was aborted)/i.test(error.message)
    || (error as { code?: unknown }).code === "ECONNRESET";
}

/** 这里不知道是谁打开的，按地址猜角色：/sim/[id] 学生作答和老师预览共用，算学生的 */
function pageOwner(route: string) {
  const role = route.match(/^\/(teacher|admin)(?=\/|$)/)?.[1] ?? "student";
  const owner = ownerOfPage(route, role);
  return owner === "unknown" ? ownerOfPage(route) : owner;
}

/** instrumentation.ts 用：没被接住的服务器错误归到功能上 */
export async function recordRequestError(error: unknown, context: { routePath: string; routeType: string }) {
  if (ordinary(error)) return;
  const route = routeOfFile(context.routePath);
  const isApi = context.routeType === "route" && route.startsWith("/api/");
  await recordFailure({
    source: isApi ? "api" : "render",
    feature: isApi ? ownerOfApi(route) : pageOwner(route),
    route,
    code: failureCode(error),
    place: placeOf(error),
  });
}

import { Prisma } from "@prisma/client";

/**
 * 接口意外报错的内存记录：给「核心功能连续失败」检查用（feature-health.service.ts）。
 *
 * AI 调用和后台任务失败都进了数据库，但接口自己抛出的意外错误（学生交卷 500、AI 没配置好）以前只打一行日志，
 * 没人看就等于没发生。这里只留最近 500 条，只记时间、哪个接口、错误类别，不记报错原文、用户和请求内容。
 * 进程重启就清空，不写数据库：出错的时候往往正是数据库写不进去的时候。
 */
export interface ServerFailure {
  at: number;
  /** 路由文件对应的路径，如 /api/submissions、/api/lms/tasks/[id]；认不出时为 unknown */
  route: string;
  /** 只可能是错误代码（SOME_CODE）、数据库错误编号（P2024）或错误类型（TypeError） */
  code: string;
}

const LIMIT = 500;
const STORE_KEY = Symbol.for("finsim.server-failures");

/** 生产构建里每个接口可能各有一份模块，所以存在 globalThis 上（和 lib/db/prisma 同样的原因） */
function store(): ServerFailure[] {
  const holder = globalThis as unknown as Record<symbol, ServerFailure[] | undefined>;
  return (holder[STORE_KEY] ??= []);
}

/** 从调用栈认出是哪个接口：源码里是 app/api/…/route.ts，生产构建里是 .next/server/app/api/…/route.js */
export function routeFromStack(stack: string | undefined): string {
  const match = stack?.replaceAll("\\", "/").match(/\/app\/(api\/[^:?()\s]+?)\/route\.[jt]s/);
  return match ? `/${match[1]}` : "unknown";
}

/** 只留代码、编号或类型名；报错原文可能带用户内容，一律不留 */
export function failureCode(err: unknown): string {
  if (err instanceof Prisma.PrismaClientKnownRequestError) return err.code;
  if (!(err instanceof Error)) return "UnknownError";
  const code = err.message.match(/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?=$|[:\s])/)?.[0];
  return (code ?? (/^[A-Za-z]{1,60}$/.test(err.name) ? err.name : "Error")).slice(0, 60);
}

export function recordServerFailure(err: unknown, stack = new Error().stack) {
  const list = store();
  list.push({ at: Date.now(), route: routeFromStack(stack), code: failureCode(err) });
  if (list.length > LIMIT) list.splice(0, list.length - LIMIT);
}

export function listServerFailures(since: Date): ServerFailure[] {
  return store().filter((row) => row.at >= since.getTime());
}

export function clearServerFailures() {
  store().length = 0;
}

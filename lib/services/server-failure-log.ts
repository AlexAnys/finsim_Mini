import { Prisma } from "@prisma/client";
import { ownerOfApi, type FailureOwner } from "@/lib/features/api-owners";

/**
 * 功能出错的记录：给「主要功能连续失败」检查（feature-health.service.ts）和「功能使用」页用。
 *
 * AI 调用和后台任务的失败本来就在数据库里（AiRun、AsyncJob）。这里补上其余的：接口意外报错、服务器渲染页面出错、
 * 页面在浏览器里崩掉、统计对账对不上，以及用户被同一个提示挡住（blocked，不算坏了，用来看设计合不合理）。
 *
 * 写进使用记录同一张表（UsageEvent，action 为 failed 或 blocked），不另建表；统计使用人数时要把这两种排除掉。
 * 只记哪个功能、哪个地址（路由，不带 id）、错误类别、什么时候、是谁遇到的；报错原文、请求和作答内容一律不记。
 * 内存里也留最近 500 条：出错的时候往往正是数据库写不进去的时候，没写进去的那些靠它补上（重启会丢）。
 */
export const FAILED_ACTION = "failed";
export const BLOCKED_ACTION = "blocked";
/** 使用记录里不是「用了功能」的动作；算使用人数、次数时要排除 */
export const NOT_USAGE_ACTIONS: readonly string[] = [FAILED_ACTION, BLOCKED_ACTION];

/** api 接口报错；render 服务器渲染页面出错；page 页面在浏览器里崩掉；script 页面没崩、但点了没反应；check 自己对账发现 */
export type FailureSource = "api" | "render" | "page" | "script" | "check";

export interface ServerFailure {
  at: number;
  feature: FailureOwner;
  source: FailureSource;
  /** 路由文件对应的路径，如 /api/submissions、/teacher/courses/[id]；认不出时为 unknown */
  route: string;
  /** 只可能是错误代码（SOME_CODE）、数据库错误编号（P2024）或错误类型（TypeError） */
  code: string;
  /** 出错的位置：正式构建里哪个文件的第几行第几列，不含内容；用同一版重新构建就能对回源码 */
  place: string | null;
  userId: string | null;
  role: string | null;
  /** 只有统计对账用：对不上的是哪几个任务、课程或学生（内部编号），下次好再对它们。不进问题单和页面 */
  ids?: string[];
  /** 已经写进数据库；没写进去的才需要从内存里补 */
  saved: boolean;
}

const LIMIT = 500;
/** 一分钟最多写库这么多条：整站出错时不能再拿写记录去压数据库。没写的还在内存里 */
const SAVE_PER_MINUTE = 20;
/** 同一个提示一分钟内只算一次：一个人连点十下，说明不了设计有问题 */
const SAME_BLOCK_MS = 60_000;
const STORE_KEY = Symbol.for("finsim.server-failures");

interface Store {
  list: ServerFailure[];
  minute: number;
  writes: number;
  blocks: Map<string, number>;
}

/** 生产构建里每个接口可能各有一份模块，所以存在 globalThis 上（和 lib/db/prisma 同样的原因） */
function store(): Store {
  const holder = globalThis as unknown as Record<symbol, Store | undefined>;
  return (holder[STORE_KEY] ??= { list: [], minute: 0, writes: 0, blocks: new Map() });
}

function mayWrite(at: number): boolean {
  const s = store();
  const minute = Math.floor(at / 60_000);
  if (s.minute !== minute) Object.assign(s, { minute, writes: 0 });
  return ++s.writes <= SAVE_PER_MINUTE;
}

/** 从调用栈认出是哪个接口：源码里是 app/api/…/route.ts，生产构建里是 .next/server/app/api/…/route.js */
export function routeFromStack(stack: string | undefined): string {
  const match = stack?.replaceAll("\\", "/").match(/\/app\/(api\/[^:?()\s]+?)\/route\.[jt]s/);
  return match ? `/${match[1]}` : "unknown";
}

/** 正在运行的版本；出错的位置只对这一版的构建产物有意义 */
export const currentBuild = () => (process.env.APP_GIT_SHA ?? "").slice(0, 12);

const FRAMES = 3;
/** 生产构建里的一行堆栈，和源码里的一行。只取文件名和行列 */
const BUILT_FRAME = /^\s+at .*\/\.next\/server\/((?:app\/[\w./()[\]-]{1,150}|chunks\/[\w-]{1,40})\.js:\d{1,7}:\d{1,7})\)?$/;
const SOURCE_FRAME = /^\s+at .*\/((?:app|lib)\/[\w./()[\]-]{1,150}\.tsx?:\d{1,7}:\d{1,7})\)?$/;

/**
 * 报错堆栈里最靠里的几处我们自己的代码，用空格隔开。第一处可能是打包进来的库或公共函数，所以多记两处。
 * 报错原文会夹着作答，多行的原文还可能写成堆栈的样子，所以先把整段原文切掉；切不掉就不记。
 */
export function placeOf(err: unknown): string | null {
  if (!(err instanceof Error) || !err.stack) return null;
  const multiline = err.message.includes("\n");
  if (multiline && !err.stack.includes(err.message)) return null;
  const lines = (multiline ? err.stack.replaceAll(err.message, "") : err.stack).trimEnd().replaceAll("\\", "/").split("\n");
  const frames = lines.slice(lines.findLastIndex((line) => !/^\s+at /.test(line)) + 1); // 只看最后连着的那一段
  const frame = process.env.NODE_ENV === "production" ? BUILT_FRAME : SOURCE_FRAME;
  const places = frames.flatMap((line) => (/node_modules|node:/.test(line) ? [] : line.match(frame)?.[1] ?? []));
  return [...new Set(places)].slice(0, FRAMES).join(" ") || null;
}

/** 请求体不是合法的 JSON 或表单、带了数据库存不了的字符、传到一半断开：是对方发来的东西不对，不是功能坏了 */
export function isBadRequestBody(err: unknown): boolean {
  if (!(err instanceof Error) || !/undici/.test(err.stack ?? "")) return false;
  return err instanceof SyntaxError || (err instanceof TypeError && /FormData|form-data|multipart|boundary/i.test(err.message));
}

function isClientFault(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return isBadRequestBody(err) || (err as { code?: unknown }).code === "ECONNRESET" || err.name === "AbortError" || err.name === "ResponseAborted"
    || /^(aborted|terminated)$|invalid byte sequence for encoding/i.test(err.message);
}

/** 只留代码、编号或类型名；报错原文可能带用户内容，一律不留 */
export function failureCode(err: unknown): string {
  if (err instanceof Prisma.PrismaClientKnownRequestError) return err.code;
  if (!(err instanceof Error)) return "UnknownError";
  if (err.message === "fetch failed") return "UPSTREAM_FETCH_FAILED"; // 连不上外部服务，错误类型却是 TypeError，会被当成我们的程序错
  const code = err.message.match(/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?=$|[:\s])/)?.[0];
  return (code ?? (/^[A-Za-z]{1,60}$/.test(err.name) ? err.name : "Error")).slice(0, 60);
}

async function save(action: string, row: Omit<ServerFailure, "saved" | "at">): Promise<boolean> {
  if (!process.env.DATABASE_URL) return false;
  try {
    // 用到时才加载：这个文件被每个接口引用，不该顺带要求测试和脚本都准备好数据库
    const { prisma } = await import("@/lib/db/prisma");
    await prisma.usageEvent.create({
      data: {
        feature: row.feature,
        action,
        userId: row.userId ?? undefined,
        role: row.role ?? undefined,
        metadata: {
          source: row.source, route: row.route.slice(0, 200), code: row.code,
          ...(row.place ? { place: row.place, build: currentBuild() } : {}),
          ...(row.ids?.length ? { ids: row.ids } : {}),
        },
      },
    });
    return true;
  } catch {
    return false; // 数据库这时候可能正坏着；内存里那份还在
  }
}

export function recordFailure(input: {
  source: FailureSource;
  feature: FailureOwner;
  route: string;
  code: string;
  place?: string | null;
  userId?: string | null;
  role?: string | null;
  ids?: string[];
}): Promise<void> {
  const { list } = store();
  const entry: ServerFailure = {
    at: Date.now(), feature: input.feature, source: input.source, route: input.route, code: input.code, place: input.place ?? null,
    userId: input.userId ?? null, role: input.role ?? null, ids: input.ids, saved: false,
  };
  list.push(entry);
  if (list.length > LIMIT) list.splice(0, list.length - LIMIT);
  if (!mayWrite(entry.at)) return Promise.resolve();
  return save(FAILED_ACTION, entry).then((ok) => {
    entry.saved = ok;
  });
}

/** 是谁遇到的；几个功能共用的接口再写明是哪个功能 */
export interface FailureContext {
  user?: { id: string; role: string };
  feature?: FailureOwner;
}

/** 接口里接住的意外错误。同步返回，写库在后台做，不拖慢也不影响给用户的回复 */
export function recordServerFailure(err: unknown, by: FailureContext = {}, stack = new Error().stack) {
  if (isClientFault(err)) return;
  const route = routeFromStack(stack);
  void recordFailure({
    source: "api", feature: by.feature ?? ownerOfApi(route, by.user?.role), route, code: failureCode(err), place: placeOf(err), userId: by.user?.id, role: by.user?.role,
  });
}

/** 没有这个功能、没登录、请求太频繁：说明不了设计有问题 */
const ORDINARY = /^(FORBIDDEN|UNAUTHORIZED|COURSE_ACCESS_DENIED|RATE_LIMIT\w*|\w*RATE_LIMITED|AI_FEATURE_COOLDOWN|\w+_NOT_FOUND|AI_\w+)$/;

/**
 * 用户被一个提示挡住（例如「题目已更新，请刷新」「配置未完成，无法发布」）。单次很正常；
 * 同一个提示反复挡住人，说明功能的设计或说法可能有问题，留给评审看，不开问题单。
 */
export function recordBlocked(code: string, by: FailureContext = {}, stack = new Error().stack) {
  if (!/^[A-Z][A-Z0-9_]{2,59}$/.test(code) || ORDINARY.test(code)) return;
  const route = routeFromStack(stack);
  if (route === "unknown" || route.startsWith("/api/cron/")) return;
  const now = Date.now();
  const { blocks } = store();
  if (now - (blocks.get(`${route} ${code}`) ?? 0) < SAME_BLOCK_MS || !mayWrite(now)) return;
  blocks.set(`${route} ${code}`, now);
  void save(BLOCKED_ACTION, { feature: by.feature ?? ownerOfApi(route, by.user?.role), source: "api", route, code, place: null, userId: null, role: null });
}

/** 内存里还没写进数据库的失败 */
export function listUnsavedFailures(since: Date): ServerFailure[] {
  return store().list.filter((row) => !row.saved && row.at >= since.getTime());
}

export function listServerFailures(since: Date): ServerFailure[] {
  return store().list.filter((row) => row.at >= since.getTime());
}

export function clearServerFailures() {
  Object.assign(store(), { list: [], minute: 0, writes: 0, blocks: new Map() });
}

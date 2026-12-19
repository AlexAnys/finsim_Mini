// 同一账号同一任务开着几个标签页时，分清哪条交卷记录是哪个标签页的、那个标签页还开不开着。
// 标签页编号存在 sessionStorage：刷新不变，新开的标签页不同。「开着」靠浏览器的 Web Locks：
// 模拟页开着时一直拿着一把以标签页编号命名的锁，页面关掉、刷新或离开时浏览器自动放开，别的标签页查得到。

const TAB_KEY = "finsim_sim_tab";
const lockPrefix = (instanceId: string) => `finsim-sim-open:${instanceId}:`;
/** 拿不到锁时等多久：刷新时旧页面的锁可能还没放开；超过这个时间就是复制出来的标签页（编号相同），换一个新编号 */
const CLAIM_WAIT_MS = 1500;

interface LockManagerLike {
  request(name: string, options: { signal?: AbortSignal }, callback: () => Promise<void>): Promise<unknown>;
  query(): Promise<{ held?: Array<{ name?: string }>; pending?: Array<{ name?: string }> }>;
}

function lockManager(): LockManagerLike | null {
  if (typeof navigator === "undefined") return null;
  return (navigator as unknown as { locks?: LockManagerLike }).locks ?? null;
}

function newTabId(): string {
  const id = crypto.randomUUID();
  try {
    sessionStorage.setItem(TAB_KEY, id);
  } catch {
    // 存不了就只在这个页面里用
  }
  return id;
}

/** 这个标签页的编号（没有就新建） */
export function currentTabId(): string {
  try {
    const id = sessionStorage.getItem(TAB_KEY);
    if (id) return id;
  } catch {
    // 读不了就新建
  }
  return newTabId();
}

/**
 * 模拟页打开时调用：拿住这个标签页在这个任务上的锁，直到 until 结束（页面关掉时浏览器也会放开）。
 * 返回这个标签页的编号。浏览器不支持 Web Locks 时照样返回编号，只是别的标签页查不到它开着。
 */
export async function holdTabPresence(instanceId: string, until: Promise<void>, signal: AbortSignal): Promise<string> {
  const locks = lockManager();
  let tab = currentTabId();
  if (!locks) return tab;
  const take = (name: string) =>
    new Promise<boolean>((resolve) => {
      const giveUp = new AbortController();
      const timer = setTimeout(() => giveUp.abort(), CLAIM_WAIT_MS);
      const stop = () => giveUp.abort();
      signal.addEventListener("abort", stop, { once: true });
      locks
        .request(name, { signal: giveUp.signal }, async () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", stop);
          resolve(true);
          await until;
        })
        .catch(() => {
          clearTimeout(timer);
          signal.removeEventListener("abort", stop);
          resolve(false);
        });
    });
  if ((await take(lockPrefix(instanceId) + tab)) || signal.aborted) return tab;
  tab = newTabId();
  await take(lockPrefix(instanceId) + tab);
  return tab;
}

/** 这个任务现在开着的标签页编号；浏览器查不了就是 null（不知道） */
export async function openTabIds(instanceId: string): Promise<Set<string> | null> {
  const locks = lockManager();
  if (!locks) return null;
  try {
    const state = await locks.query();
    const prefix = lockPrefix(instanceId);
    const ids = new Set<string>();
    for (const lock of [...(state.held ?? []), ...(state.pending ?? [])]) {
      if (lock.name?.startsWith(prefix)) ids.add(lock.name.slice(prefix.length));
    }
    return ids;
  } catch {
    return null;
  }
}

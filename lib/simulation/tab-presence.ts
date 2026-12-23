// 同一账号同一任务开着几个标签页时，分清哪条交卷记录是哪个标签页的、那个标签页还开不开着。
// 标签页编号存在 sessionStorage：刷新不变，新开的标签页不同。「开着」靠浏览器的 Web Locks：
// 模拟页开着时一直拿着一把以标签页编号命名的锁，页面关掉、刷新或离开时浏览器自动放开，别的标签页查得到。

const TAB_KEY = "finsim_sim_tab";
const lockPrefix = (instanceId: string) => `finsim-sim-open:${instanceId}:`;
/** 拿不到锁时等多久：刷新时旧页面的锁可能还没放开；超过这个时间就是复制出来的标签页（编号相同），换一个新编号 */
const CLAIM_WAIT_MS = 1500;

interface LockManagerLike {
  request(name: string, options: { signal?: AbortSignal }, callback: () => Promise<unknown>): Promise<unknown>;
  query(): Promise<{ held?: Array<{ name?: string }>; pending?: Array<{ name?: string }> }>;
}

function lockManager(): LockManagerLike | null {
  if (typeof navigator === "undefined") return null;
  return (navigator as unknown as { locks?: LockManagerLike }).locks ?? null;
}

function newTabId(): string {
  const id = crypto.randomUUID();
  try {
    // eslint-disable-next-line finsim/storage-key-needs-user -- 只记这个标签页的编号，和人无关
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

/** 等另一个标签页做完交卷判断最多等多久；超过就请学生稍后再点（编号和记录都不动） */
const HAND_IN_WAIT_MS = 20_000;

/**
 * 同一账号同一任务的「确认交卷」判断在各标签页之间排队：拿到锁才读本机记录、核对服务器、定下编号并记下，
 * 记下后才放锁（发请求在锁外）。这样两个标签页同时确认同一份草稿时，后一个一定能看到前一个刚记下的编号，
 * 不会各自新建一个。浏览器不支持 Web Locks 时照常进行，不排队。
 */
export async function withHandInLock<T>(instanceId: string, run: () => Promise<T>): Promise<T> {
  const locks = lockManager();
  if (!locks) return run();
  const giveUp = new AbortController();
  const timer = setTimeout(() => giveUp.abort(), HAND_IN_WAIT_MS);
  let started = false;
  try {
    return (await locks.request(`finsim-sim-hand-in:${instanceId}`, { signal: giveUp.signal }, async () => {
      started = true;
      clearTimeout(timer);
      return run();
    })) as T;
  } catch (err) {
    if (!started) throw new Error("另一个页面正在交这份作业，请稍后再点确认");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

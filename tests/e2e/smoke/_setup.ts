/**
 * 5 主线 smoke 共享 helper.
 * 严格用 seeded baseline 账号 (npm run db:seed):
 *   teacher1@finsim.edu.cn / password123
 *   student1@finsim.edu.cn / password123 (Class A)
 */
import { expect, request, type Browser, type Page, type APIRequestContext } from "@playwright/test";

export const SMOKE_ACCOUNTS = {
  teacher1: { email: "teacher1@finsim.edu.cn", password: "password123" },
  teacher2: { email: "teacher2@finsim.edu.cn", password: "password123" },
  student1: { email: "student1@finsim.edu.cn", password: "password123" },
  student2: { email: "student2@finsim.edu.cn", password: "password123" },
  student3: { email: "student3@finsim.edu.cn", password: "password123" },
  student5: { email: "student5@finsim.edu.cn", password: "password123" },
  admin: { email: "admin@finsim.edu.cn", password: "password123" },
} as const;

export type AccountKey = keyof typeof SMOKE_ACCOUNTS;

/** 创建独立 browser context 并以指定账号登录，返回 page. */
export async function loginAs(browser: Browser, account: AccountKey): Promise<Page> {
  const { email, password } = SMOKE_ACCOUNTS[account];

  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.goto("/login");
    await page.fill('input[type="email"]', email);
    await page.fill('input[type="password"]', password);
    await Promise.all([
      page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 30_000 }),
      page.click('button[type="submit"]'),
    ]);
    return page;
  } catch (error) {
    await context.close();
    throw error;
  }
}

/** 只调接口、不开页面的检查用这个登录，用完要 dispose. */
export async function apiLoginAs(baseURL: string, account: AccountKey): Promise<APIRequestContext> {
  const context = await request.newContext({ baseURL });
  const { csrfToken } = await (await context.get("/api/auth/csrf")).json();
  await context.post("/api/auth/callback/credentials", { form: { csrfToken, ...SMOKE_ACCOUNTS[account], json: "true" } });
  const session = await (await context.get("/api/auth/session")).json();
  expect(session?.user?.email, `${account} 登录`).toBe(SMOKE_ACCOUNTS[account].email);
  return context;
}

/**
 * GET /api/lms/task-instances?take=N 拿可见 instance, 按 status/taskType 优先排序.
 * 若 baseline seed 不含该类 instance 则返回 null.
 */
export async function findAvailableInstance(
  request: APIRequestContext,
  filter?: { status?: string; taskType?: string },
): Promise<{ id: string; taskId: string; title: string; status: string; taskType: string } | null> {
  const res = await request.get(`/api/lms/task-instances?take=50`);
  if (!res.ok()) return null;
  const json = await res.json();
  if (!json?.success) return null;
  const items: Array<{
    id: string;
    taskId: string;
    title: string;
    status: string;
    taskType: string;
  }> = json.data?.items ?? json.data ?? [];
  let matched = items;
  if (filter?.status) matched = matched.filter((i) => i.status === filter.status);
  if (filter?.taskType) matched = matched.filter((i) => i.taskType === filter.taskType);
  return matched[0] ?? null;
}

/** 当前登录用户的 classId (student 才会有). */
export async function getOwnClassId(request: APIRequestContext): Promise<string | null> {
  const res = await request.get("/api/users/me");
  if (!res.ok()) return null;
  const json = await res.json();
  return json?.data?.classId ?? null;
}

/** 已 publish 的 instance 必须先 close 才能 delete; task 必须等 instance 删完才能 delete. */
export async function cleanupPublishedTaskAndInstance(
  request: APIRequestContext,
  taskId: string,
  instanceId: string,
  extraSubmissionIds: string[] = [],
): Promise<void> {
  for (const subId of extraSubmissionIds) {
    await request.delete(`/api/submissions/${subId}`).catch(() => {});
  }
  await request.post(`/api/lms/task-instances/${instanceId}/close`).catch(() => {});
  await request.delete(`/api/lms/task-instances/${instanceId}`).catch(() => {});
  await request.delete(`/api/tasks/${taskId}`).catch(() => {});
}

/** 给主线 smoke 用的一次性后置: 删除 smoke 创建的 SB post (deterministic cleanup). */
export async function cleanupSmokeSbPosts(
  request: APIRequestContext,
  titleContains: string,
): Promise<void> {
  try {
    const res = await request.get(`/api/study-buddy/posts?take=50`);
    if (!res.ok()) return;
    const json = await res.json();
    const posts: Array<{ id: string; title?: string }> = json?.data ?? [];
    for (const p of posts) {
      if (p.title && p.title.includes(titleContains)) {
        await request.delete(`/api/study-buddy/posts/${p.id}`).catch(() => {});
      }
    }
  } catch {
    // best-effort cleanup
  }
}

/** 断言响应是 success: true */
export function assertApiSuccess(res: { status(): number }, body: { success?: boolean }) {
  expect([200, 201]).toContain(res.status());
  expect(body.success).toBe(true);
}

import type { Page } from "@playwright/test";

/**
 * Read-only page sweep: opens every page a signed-in role can reach (its menu pages plus the links
 * found on them) and reports anything a user would see as broken. Writes are blocked, so it is safe
 * on any copy of the site. One or two examples of each detail page (courses/[id], tasks/[id] …) are enough.
 */
export const ROLE_PAGES = {
  anonymous: ["/login", "/register", "/privacy", "/terms"],
  student: ["/dashboard", "/courses", "/tasks", "/grades", "/schedule", "/study-buddy", "/settings"],
  teacher: [
    "/teacher/dashboard", "/teacher/courses", "/teacher/tasks", "/teacher/tasks?tab=published", "/teacher/analytics",
    "/teacher/analytics-v2", "/teacher/announcements", "/teacher/groups", "/teacher/schedule",
    "/teacher/study-buddy", "/teacher/ai-assistant", "/teacher/ai-settings", "/teacher/ai-usage", "/teacher/ai-workbench",
  ],
  admin: ["/admin/audit", "/admin/feedback", "/admin/features", "/admin/usage"],
} as const;

// Tags of the app's own error states (components/states); titles can be customised, tags are not.
// Empty lists and "no results" are fine.
const BROKEN_TAG = /^错误 · \d{3}$/;
const SKIP = /^\/api\/|logout|signout|download|export|\.(pdf|docx?|xlsx?|csv|zip)$/i;
const ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)$/i;
export const pageShape = (path: string) => path.split("/").map((part) => (ID.test(part) ? ":id" : part)).join("/");

export async function sweepPages(
  page: Page,
  starts: readonly string[],
  { perShape = 2, limit = 60, settleMs = 8_000, expectedRefusal = /^$/, inspect }: {
    perShape?: number; limit?: number; settleMs?: number; expectedRefusal?: RegExp;
    /** Extra per-page checks (ui-checks.ts); their findings are keyed by page shape, not failures by themselves. */
    inspect?: (page: Page) => Promise<string[]>;
  } = {},
): Promise<{ visited: string[]; problems: string[]; findings: string[] }> {
  const origin = new URL(page.url()).origin; // the page is already on the site (after login, or on /login)
  const problems: string[] = [];
  const findings: string[] = [];
  let current = "";
  page.on("pageerror", (error) => problems.push(`${current}: 页面脚本报错 ${error.message.slice(0, 200)}`));
  page.on("console", (message) => {
    if (message.type() === "error" && /error boundary/i.test(message.text())) problems.push(`${current}: 进入错误页 ${message.text().slice(0, 200)}`);
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    // Any failed data request on a page the role reached by its own links means something it shows is broken.
    const refused = url.pathname.startsWith("/api/") && response.status() >= 400 && !expectedRefusal.test(url.pathname);
    const failed = response.status() >= 500 || refused;
    if (url.origin === origin && failed) problems.push(`${current}: ${response.request().method()} ${url.pathname} 返回 ${response.status()}`);
  });
  // Never change data: only reads reach the app.
  await page.route((url) => url.origin === origin, (route) =>
    ["GET", "HEAD"].includes(route.request().method()) ? route.continue() : route.abort("blockedbyclient"));

  const queue = [...starts];
  const visited: string[] = [];
  const perShapeCount = new Map<string, number>();
  while (queue.length && visited.length < limit) {
    const target = queue.shift()!;
    const path = target.split("?")[0];
    const shape = pageShape(path);
    if (visited.some((seen) => seen.split("?")[0] === path) || (perShapeCount.get(shape) ?? 0) >= perShape) continue;
    perShapeCount.set(shape, (perShapeCount.get(shape) ?? 0) + 1);
    visited.push(target);
    current = target;
    const response = await page.goto(target, { waitUntil: "load" }).catch((error: Error) => {
      problems.push(`${target}: 打不开 ${error.message.split("\n")[0]}`);
      return null;
    });
    if (!response) continue;
    if (response.status() >= 400) problems.push(`${target}: 页面返回 ${response.status()}`);
    await page.waitForLoadState("networkidle", { timeout: settleMs }).catch(() => undefined);
    const landed = new URL(page.url()).pathname;
    if (landed.startsWith("/login") && !path.startsWith("/login")) problems.push(`${target}: 被退回登录页`);
    const brokenTag = page.getByText(BROKEN_TAG);
    if (await brokenTag.count()) problems.push(`${target}: 显示「${await brokenTag.first().innerText()}」`);
    if (inspect) for (const finding of await inspect(page)) findings.push(`${shape} ${finding}`);
    const links = await page.locator("a[href^='/']").evaluateAll((anchors) => anchors.map((a) => a.getAttribute("href") ?? ""));
    for (const href of links) {
      const next = href.split("#")[0];
      if (next && !SKIP.test(next.split("?")[0])) queue.push(next);
    }
  }
  await page.unrouteAll({ behavior: "ignoreErrors" });
  return { visited, problems: [...new Set(problems)], findings: [...new Set(findings)] };
}

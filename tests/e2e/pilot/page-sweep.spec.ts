import { test, expect } from "@playwright/test";
import { login } from "./fixtures";
import { pilotTarget } from "./target";
import { ROLE_PAGES, sweepPages } from "../infra/page-sweep";

// Every page each role can reach still opens on the compiled build: no error page, crash or 5xx.
const roles = [["anonymous", ""], ["student", "student1@finsim.edu.cn"], ["teacher", "teacher1@finsim.edu.cn"], ["admin", "admin@finsim.edu.cn"]] as const;
for (const [role, email] of roles) {
  test(`${role} can open every page it reaches`, async ({ browser }) => {
    test.setTimeout(10 * 60_000);
    const page = email ? await login(browser, email) : await anonymous(browser);
    try {
      // Student self-registration is closed by default; the register page says so instead of listing classes.
      const { visited, problems } = await sweepPages(page, ROLE_PAGES[role], { expectedRefusal: /^\/api\/classes$/ });
      test.info().annotations.push({ type: "visited", description: visited.join(" ") });
      expect(visited.length).toBeGreaterThanOrEqual(ROLE_PAGES[role].length);
      expect(problems, problems.join("\n")).toEqual([]);
    } finally {
      await page.context().close();
    }
  });
}

// Guards the guard: a page a student must not see, a missing record and an admin page are all reported.
test("the sweep itself reports forbidden and missing pages", async ({ browser }) => {
  const page = await login(browser, "student1@finsim.edu.cn");
  try {
    const { problems } = await sweepPages(page, ["/teacher/dashboard", "/admin/audit", "/courses/00000000-0000-0000-0000-000000000000"], { limit: 3 });
    expect(problems.join("\n")).toContain("/teacher/dashboard: 显示「错误 · 403」");
    expect(problems.join("\n")).toContain("/admin/audit: 显示「错误 · 403」");
    expect(problems.join("\n")).toMatch(/GET \/api\/lms\/courses\/0{8}-.* 返回 404/);
  } finally {
    await page.context().close();
  }
});

async function anonymous(browser: import("@playwright/test").Browser) {
  const context = await browser.newContext({ baseURL: pilotTarget().baseURL });
  const page = await context.newPage();
  await page.goto("/login");
  return page;
}

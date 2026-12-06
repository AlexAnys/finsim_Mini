import { test, expect } from "@playwright/test";
import { login } from "./fixtures";
import { ROLE_PAGES, sweepPages } from "../infra/page-sweep";

// Every page each role can reach still opens on the compiled build: no error page, crash or 5xx.
const roles = [["anonymous", ""], ["student", "student1@finsim.edu.cn"], ["teacher", "teacher1@finsim.edu.cn"], ["admin", "admin@finsim.edu.cn"]] as const;
for (const [role, email] of roles) {
  test(`${role} can open every page it reaches`, async ({ browser }) => {
    test.setTimeout(10 * 60_000);
    const page = email ? await login(browser, email) : await anonymous(browser);
    try {
      const { visited, problems } = await sweepPages(page, ROLE_PAGES[role]);
      test.info().annotations.push({ type: "visited", description: visited.join(" ") });
      expect(visited.length).toBeGreaterThanOrEqual(ROLE_PAGES[role].length);
      expect(problems, problems.join("\n")).toEqual([]);
    } finally {
      await page.context().close();
    }
  });
}

async function anonymous(browser: import("@playwright/test").Browser) {
  const context = await browser.newContext({ baseURL: process.env.PILOT_BASE_URL || "http://127.0.0.1:3107" });
  const page = await context.newPage();
  await page.goto("/login");
  return page;
}

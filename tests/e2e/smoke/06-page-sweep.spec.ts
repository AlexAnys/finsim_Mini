import { test, expect, type Page } from "@playwright/test";
import { loginAs, type AccountKey } from "./_setup";
import { ROLE_PAGES, sweepPages } from "../infra/page-sweep";

// After each staging deploy: every page each seeded role reaches opens without an error page,
// crash or 5xx. Read-only (writes are blocked), one example of each detail page. Staging has no address to open, so
// each page's picture is kept in test-results/, which every run uploads.
const roles: Array<[keyof typeof ROLE_PAGES, AccountKey | null]> = [["anonymous", null], ["student", "student1"], ["teacher", "teacher1"], ["admin", "admin"]];
for (const [role, account] of roles) {
  test(`smoke-06 ${role} 能打开的页面都正常`, async ({ browser }) => {
    test.setTimeout(15 * 60_000);
    const page = account ? await loginAs(browser, account) : await (await browser.newContext()).newPage();
    try {
      if (!account) await page.goto("/login");
      let pictures = 0;
      const inspect = async (current: Page) => {
        const name = new URL(current.url()).pathname.replace(/\W+/g, "-");
        await current.screenshot({ path: test.info().outputPath(`${String(++pictures).padStart(2, "0")}${name}.png`), fullPage: true }).catch(() => undefined);
        return [];
      };
      const { visited, problems } = await sweepPages(page, ROLE_PAGES[role], { perShape: 1, limit: 25, settleMs: 5_000, expectedRefusal: /^\/api\/classes$/, inspect });
      test.info().annotations.push({ type: "visited", description: visited.join(" ") });
      expect(visited.length).toBeGreaterThanOrEqual(ROLE_PAGES[role].length);
      expect(problems, problems.join("\n")).toEqual([]);
    } finally {
      await page.context().close();
    }
  });
}

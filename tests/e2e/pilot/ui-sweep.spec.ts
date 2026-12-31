import { test, expect, type Browser, type BrowserContextOptions } from "@playwright/test";
import { login } from "./fixtures";
import { pilotTarget } from "./target";
import { ROLE_PAGES, pageShape, sweepPages } from "../infra/page-sweep";
import { inspectPage, PHONE } from "../infra/ui-checks";
import { KNOWN_UI_FINDINGS } from "../infra/known-issues";

// Every page each role reaches, on a computer, a phone and an upright tablet: no button that does nothing, no placeholder
// copy, and on the phone and tablet nothing wider than the screen or covered. Problems already on the fix list are in
// known-issues.ts; a new one fails here, and so does a listed one that is gone (remove it from the list when you fix it).
// The tablet is wide enough for the md layout but still has the phone's fixed top bar.
const TABLET = { viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true } as const;
const SCREEN: Record<string, BrowserContextOptions | undefined> = { phone: PHONE, tablet: TABLET };
const roles = [["anonymous", ""], ["student", "student1@finsim.edu.cn"], ["teacher", "teacher1@finsim.edu.cn"], ["admin", "admin@finsim.edu.cn"]] as const;
for (const device of ["computer", "phone", "tablet"] as const) {
  for (const [role, email] of roles) {
    test(`${role} pages on a ${device}: no dead buttons, placeholders or layout breaks`, async ({ browser }) => {
      test.setTimeout(10 * 60_000);
      const page = await open(browser, email, SCREEN[device]);
      try {
        const { visited, problems, findings } = await sweepPages(page, ROLE_PAGES[role], {
          expectedRefusal: /^\/api\/classes$/,
          inspect: async (p) => (await inspectPage(p, { phone: device !== "computer" })).map((f) => (device === "tablet" ? f.replace(/^手机/, "平板") : f)),
        });
        // Known entries are "<role> <device> <page or *> <finding>"; * stands for every page the role opens.
        const known = Object.keys(KNOWN_UI_FINDINGS).map((k) => k.split(" ")).filter(([r, d]) => r === role && d === device);
        const matches = (entry: string[], finding: string) => {
          const [shape, ...rest] = finding.split(" ");
          return (entry[2] === "*" || entry[2] === shape) && entry.slice(3).join(" ") === rest.join(" ");
        };
        const shapes = new Set(visited.map((path) => pageShape(path.split("?")[0])));
        const unexpected = findings.filter((f) => !known.some((entry) => matches(entry, f)));
        const fixed = known.filter((entry) => (entry[2] === "*" || shapes.has(entry[2])) && !findings.some((f) => matches(entry, f)))
          .map((entry) => entry.join(" "));
        test.info().annotations.push({ type: "visited", description: visited.join(" ") });
        // A page that errors on this device (phone-only failures included) must not pass just because it shows no UI finding.
        expect(problems, `页面出错：\n${problems.join("\n")}`).toEqual([]);
        expect(unexpected, `新出现的问题：\n${unexpected.join("\n")}`).toEqual([]);
        expect(fixed, `这些已知问题现在没有了，请从 tests/e2e/infra/known-issues.ts 删掉：\n${fixed.join("\n")}`).toEqual([]);
      } finally {
        await page.context().close();
      }
    });
  }
}

// Guards the guard: each kind of finding is really reported, and live controls are not.
test("the UI checks report dead buttons, placeholders, overflow and covered controls", async ({ browser }) => {
  const context = await browser.newContext({ ...PHONE });
  const page = await context.newPage();
  try {
    await page.setContent(`<meta name="viewport" content="width=device-width"><body style="margin:0">
      <button>没接功能</button>
      <form><button type="submit">提交表单</button></form>
      <a href="/x"><button>链接里的按钮</button></a>
      <p>导出功能即将上线</p>
      <div style="width:600px;height:10px"></div>
      <button style="position:absolute;top:200px;left:20px" type="submit" form="f">被挡住</button>
      <div style="position:absolute;top:190px;left:0;width:390px;height:60px;background:#fff">浮层</div></body>`);
    const findings = await inspectPage(page, { phone: true });
    expect(findings).toContain("按钮点了没反应「没接功能」");
    expect(findings).toContain("占位文字「导出功能即将上线」");
    expect(findings).toContain("手机上页面比屏幕宽，可以左右拖动");
    expect(findings).toContain("手机上「被挡住」被「浮层」挡住");
    expect(findings.join("\n")).not.toMatch(/提交表单|链接里的按钮/);
  } finally {
    await context.close();
  }
});

async function open(browser: Browser, email: string, screen?: BrowserContextOptions) {
  if (email) return login(browser, email, screen);
  const context = await browser.newContext({ baseURL: pilotTarget().baseURL, ...screen });
  const page = await context.newPage();
  await page.goto("/login");
  return page;
}

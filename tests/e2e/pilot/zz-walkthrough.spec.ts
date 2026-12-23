import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { Browser, Page } from "@playwright/test";
import { test, api, createPublished, gradeRow, login, submitSimulation, answerDocx } from "./fixtures";
import { pilotDatabase, pilotTarget } from "./target";
import { ROLE_PAGES, pageShape, sweepPages } from "../infra/page-sweep";
import { PHONE } from "../infra/ui-checks";

// 只在走查用的临时分支上：把每个页面、每个标签页、出错和空数据的样子都截下来，最后一条故意失败，让截图打包上传。
const DIR = "test-results/pilot/walk";
const note = (line: string) => { mkdirSync(DIR, { recursive: true }); appendFileSync(`${DIR}/notes.txt`, line + "\n"); console.log(`@@ ${line}`); };
const seen = new Set<string>();
/** 不看图也能发现的样子问题：横向溢出、字被截掉、字叠在一起、按钮太小、代码字样、一直在加载 */
const looks = (page: Page) => page.evaluate(() => {
  const out: string[] = [];
  const W = window.innerWidth;
  const text = (el: Element) => ((el as HTMLElement).innerText || el.getAttribute("aria-label") || el.tagName).trim().replace(/\s+/g, " ").slice(0, 30);
  const visible = (el: Element) => { const r = el.getBoundingClientRect(), c = getComputedStyle(el); return r.width > 1 && r.height > 1 && c.visibility !== "hidden" && c.display !== "none" && Number(c.opacity) > 0.05; };
  const scrolls = (el: Element | null): boolean => { for (let e = el; e && e !== document.body; e = e.parentElement) if (/auto|scroll/.test(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 2) return true; return false; };
  if (document.documentElement.scrollWidth > W + 2) out.push(`页面比屏幕宽 ${document.documentElement.scrollWidth - W}px`);
  const leaves = [...document.querySelectorAll("body *")].filter((el) => visible(el) && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim()));
  let tiny = 0;
  for (const el of leaves) {
    const r = el.getBoundingClientRect(), c = getComputedStyle(el);
    if (parseFloat(c.fontSize) < 11) tiny++;
    if (r.right > W + 2 && !scrolls(el.parentElement)) out.push(`跑出右边「${text(el)}」`);
    if (el.scrollWidth > el.clientWidth + 2 && /hidden|clip/.test(c.overflowX) && c.textOverflow !== "ellipsis" && c.display !== "inline" && r.width > 8) out.push(`字被截掉「${text(el)}」`);
  }
  if (tiny > 3) out.push(`${tiny} 处字小于 11px`);
  const boxes = leaves.slice(0, 600).map((el) => { const g = document.createRange(); g.selectNodeContents(el); return { el, r: g.getBoundingClientRect(), fixed: (() => { for (let e: Element | null = el; e; e = e.parentElement) if (/fixed|sticky/.test(getComputedStyle(e).position)) return true; return false; })() }; }).filter((b) => b.r.width > 4 && !b.fixed);
  let stacked = 0;
  for (let i = 0; i < boxes.length && stacked < 4; i++) for (let j = i + 1; j < boxes.length && stacked < 4; j++) {
    const a = boxes[i], b = boxes[j];
    if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
    const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
    if (w > 6 && h > 6 && w * h > 0.35 * Math.min(a.r.width * a.r.height, b.r.width * b.r.height)) { stacked++; out.push(`字叠在一起「${text(a.el)}」和「${text(b.el)}」`); }
  }
  if (W < 500) {
    const small = [...document.querySelectorAll("button, a[href], [role=tab], input[type=checkbox], [role=checkbox], [role=radio]")].filter((el) => { const r = el.getBoundingClientRect(); return visible(el) && (r.height < 24 || r.width < 24); });
    if (small.length) out.push(`手机上 ${small.length} 个点按处小于 24px：${[...new Set(small.map(text))].slice(0, 6).join("、")}`);
  }
  const all = document.body.innerText;
  for (const m of new Set(all.match(/undefined|NaN|\[object|Invalid Date|\bnull\b|UUID|[A-Z]{3,}_[A-Z_]{3,}|\b(?:draft|published|graded|submitted|failed|queued|Loading|Error|Failed)\b/g) ?? [])) out.push(`代码字样「${m}」`);
  if (/加载中|正在加载|载入中/.test(all)) out.push("还在显示加载中");
  return [...new Set(out)].slice(0, 14);
});
let n = 0;
async function shot(page: Page, name: string) {
  mkdirSync(DIR, { recursive: true });
  const file = `${DIR}/${String(++n).padStart(3, "0")}-${name.replace(/[^\w一-鿿-]+/g, "_").slice(0, 90)}`;
  await page.screenshot({ path: `${file}.jpg`, type: "jpeg", quality: 50, fullPage: true }).catch((e: Error) => note(`${name}: 截图失败 ${e.message.split("\n")[0]}`));
  const words = await page.evaluate(() => document.body.innerText).catch(() => "");
  writeFileSync(`${file}.txt`, page.url() + "\n" + words);
  const found = await looks(page).catch((e: Error) => [`没看成：${e.message.split("\n")[0]}`]);
  if (found.length) note(`〔样子〕${name}: ${found.join("；")}`);
  const flat = words.replace(/[a-z]+-[0-9a-f-]{36}/g, "ID").replace(/\s*\n\s*/g, " / ").slice(0, 2_600);
  if (!seen.has(flat) && !(name.includes("phone") && /^(teacher|student|admin)/.test(name))) { seen.add(flat); console.log(`## ${name} ${new URL(page.url()).pathname}\n${flat}`); }
}
async function step(name: string, page: Page, run: () => Promise<unknown>) {
  try { await run(); } catch (e) { note(`【没走通】${name}: ${(e as Error).message.split("\n").slice(0, 3).join(" ")}`); }
  await shot(page, name);
}
const sizes = [["computer", undefined], ["phone", PHONE]] as const;
const settle = async (page: Page) => { await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => undefined); await page.waitForTimeout(300); };

const roles = [["student", "student1@finsim.edu.cn", "student"], ["teacher1", "teacher1@finsim.edu.cn", "teacher"], ["teacher2", "teacher2@finsim.edu.cn", "teacher"], ["admin", "admin@finsim.edu.cn", "admin"]] as const;
for (const [size, options] of sizes) for (const [who, email, role] of roles) {
  test(`看遍 ${who} ${size}`, async ({ browser }) => {
    test.setTimeout(12 * 60_000);
    const page = await login(browser, email, options);
    const { visited, problems } = await sweepPages(page, ROLE_PAGES[role], {
      limit: 45, settleMs: 5_000, inspect: async (p) => {
        const at = `${who}-${size}-${pageShape(new URL(p.url()).pathname)}`;
        await shot(p, at);
        const tabs = p.getByRole("tab");
        const count = Math.min(await tabs.count(), 10);
        for (let i = 0; i < count; i++) {
          const tab = tabs.nth(i);
          if (!await tab.isVisible() || await tab.getAttribute("aria-selected") === "true") continue;
          const label = (await tab.innerText()).trim();
          await tab.click({ timeout: 3_000 }).catch(() => note(`${at}: 标签「${label}」点不动`));
          await settle(p); await shot(p, `${at}-标签${label}`);
        }
        return [];
      },
    });
    note(`${who} ${size} 看了 ${visited.length} 页：${visited.join(" ")}`);
    for (const p of problems) note(`【页面出错】${who} ${size} ${p}`);
    await page.context().close();
  });
}

async function newUser(role: "student" | "teacher") {
  const db = new PrismaClient({ datasources: { db: { url: pilotDatabase().databaseURL } } });
  const teacher = await db.user.findUniqueOrThrow({ where: { email: "teacher1@finsim.edu.cn" } });
  const id = randomUUID().slice(0, 8);
  const emptyClass = role === "student" ? await db.class.create({ data: { name: `空班级-${id}`, createdBy: teacher.id } }) : null;
  const user = await db.user.create({ data: { email: `new-${role}-${id}@finsim.edu.cn`, name: role === "student" ? "新同学" : "新老师", role, classId: emptyClass?.id, passwordHash: teacher.passwordHash } });
  await db.$disconnect();
  return user.email;
}
for (const [size, options] of sizes) for (const role of ["student", "teacher"] as const) {
  test(`刚注册、什么都没有 ${role} ${size}`, async ({ browser }) => {
    test.setTimeout(6 * 60_000);
    const page = await login(browser, await newUser(role), options);
    for (const path of ROLE_PAGES[role]) { await page.goto(path); await settle(page); await shot(page, `空-${role}-${size}-${path}`); }
    await page.context().close();
  });
  test(`接口出错、断网 ${role} ${size}`, async ({ browser }) => {
    test.setTimeout(8 * 60_000);
    const page = await login(browser, role === "student" ? "student1@finsim.edu.cn" : "teacher2@finsim.edu.cn", options);
    const data = (url: URL) => url.pathname.startsWith("/api/") && !url.pathname.startsWith("/api/auth");
    for (const kind of ["出错", "断网"] as const) {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await page.route(data, (route) => kind === "断网" ? route.abort("internetdisconnected") : route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ success: false, error: { code: "INTERNAL_ERROR", message: "服务器内部错误" } }) }));
      for (const path of ROLE_PAGES[role]) { await page.goto(path); await settle(page); await shot(page, `${kind}-${role}-${size}-${path}`); }
    }
    await page.context().close();
  });
}

const quiz = { taskType: "quiz", quizConfig: { mode: "fixed", timeLimitMinutes: 30, showCorrectAnswer: true }, quizQuestions: [
  { type: "single_choice", prompt: "分散投资主要降低哪种风险？", options: [{ id: "A", text: "非系统性风险" }, { id: "B", text: "系统性风险" }], correctOptionIds: ["A"], points: 2, order: 0, explanation: "分散只能降低个别资产的风险" },
  { type: "multiple_choice", prompt: "下面哪些属于固定收益类产品？", options: [{ id: "A", text: "国债" }, { id: "B", text: "股票" }, { id: "C", text: "企业债" }], correctOptionIds: ["A", "C"], points: 3, order: 1 },
  { type: "true_false", prompt: "高收益通常伴随高风险。", options: [{ id: "A", text: "正确" }, { id: "B", text: "错误" }], correctOptionIds: ["A"], points: 1, order: 2 },
  { type: "short_answer", prompt: "用一句话解释什么是流动性。", correctAnswer: "资产快速变现且不明显损失价值的能力", points: 3, order: 3 },
] };
const criteria = [{ name: "风险解释", maxPoints: 60, order: 0 }, { name: "建议可行", maxPoints: 40, order: 1 }];

async function onSize(browser: Browser, email: string, options: typeof PHONE | undefined) { return login(browser, email, options); }

for (const [size, options] of sizes) {
  test(`测验从作答到看成绩 ${size}`, async ({ pilot, browser }) => {
    test.setTimeout(6 * 60_000);
    const instance = await createPublished(pilot, quiz);
    const s = await onSize(browser, "student1@finsim.edu.cn", options);
    const t = await onSize(browser, "teacher1@finsim.edu.cn", options);
    await s.goto(`/tasks/${instance.id}`); await settle(s); await shot(s, `测验-${size}-1打开`);
    await step(`测验-${size}-2作答完`, s, async () => {
      // 一题一页，要点「下一题」
      const next = () => s.getByRole("button", { name: "下一题" }).click({ timeout: 8_000 });
      await s.getByRole("radio", { name: /非系统性风险/ }).check({ timeout: 8_000 }); await next();
      await s.getByRole("checkbox", { name: /国债/ }).check({ timeout: 8_000 });
      await s.getByRole("checkbox", { name: /企业债/ }).check({ timeout: 8_000 }); await next();
      await shot(s, `测验-${size}-2判断题`);
      await s.getByRole("radio", { name: /正确/ }).first().check({ timeout: 8_000 }); await next();
      await s.locator("textarea").first().fill("需要用钱时能很快换成现金，而且不怎么亏。", { timeout: 8_000 });
    });
    await step(`测验-${size}-3断网交卷`, s, async () => {
      await s.context().setOffline(true);
      await s.getByRole("button", { name: "提交答卷", exact: true }).click({ timeout: 8_000 });
      await s.waitForTimeout(2_500);
    });
    await step(`测验-${size}-4恢复后连点两下交卷`, s, async () => {
      await s.context().setOffline(false);
      await s.getByRole("button", { name: "提交答卷", exact: true }).dblclick({ timeout: 8_000 });
      await s.waitForTimeout(3_000);
    });
    const row = await gradeRow(pilot, instance.id).catch((e: Error) => { note(`【没走通】测验 ${size} 没出分 ${e.message.split("\n")[0]}`); return null; });
    note(`测验 ${size} 交了 ${await pilot.db.submission.count({ where: { taskInstanceId: instance.id } })} 份，得分 ${row?.score}/${row?.maxScore}`);
    await s.goto(`/tasks/${instance.id}`); await settle(s); await shot(s, `测验-${size}-5交完再打开`);
    await s.goto("/grades"); await settle(s); await shot(s, `测验-${size}-6没公布时的成绩页`);
    await t.goto(`/teacher/instances/${instance.id}`); await settle(t); await shot(t, `测验-${size}-7老师任务页`);
    await step(`测验-${size}-8老师打开批改`, t, async () => {
      await t.getByRole("tab", { name: /提交/ }).click({ timeout: 8_000 }); await settle(t);
      await t.getByRole("button", { name: /查看|批改|评阅/ }).first().click({ timeout: 8_000 }); await t.waitForTimeout(1_000);
    });
    if (row) await api(pilot.teacher.request, "post", `/api/submissions/${row.id}/release`, { released: true });
    await s.goto("/grades"); await settle(s); await shot(s, `测验-${size}-9公布后的成绩页`);
    await step(`测验-${size}-10学生看反馈`, s, async () => { await s.getByText(pilot.prefix, { exact: false }).first().click({ timeout: 8_000 }); await s.waitForTimeout(1_200); });
    await s.goto(`/tasks/${instance.id}`); await settle(s); await shot(s, `测验-${size}-11公布后再打开任务`);
    await Promise.all([s.context().close(), t.context().close()]);
  });

  test(`主观题带附件 ${size}`, async ({ pilot, browser }) => {
    test.setTimeout(6 * 60_000);
    const instance = await createPublished(pilot, { taskType: "subjective", subjectiveConfig: { prompt: "说明你会怎样给一位刚工作的客户做资产配置。", allowAttachment: true, maxAttachments: 2, allowedAttachmentTypes: ["pdf", "docx", "image"], wordLimit: 500 }, scoringCriteria: criteria });
    const s = await onSize(browser, "student1@finsim.edu.cn", options);
    const other = await onSize(browser, "student1@finsim.edu.cn", options ? undefined : PHONE);
    await s.goto(`/tasks/${instance.id}`); await settle(s); await shot(s, `主观-${size}-1打开`);
    await step(`主观-${size}-2写完`, s, async () => {
      await s.locator("textarea").first().fill("先留六个月生活费做应急金，其余按六成指数基金、四成债券基金配置，每年检查一次。", { timeout: 8_000 });
      await s.locator('input[type="file"]').setInputFiles({ name: "配置说明.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: await answerDocx("附件里的说明") });
      await s.waitForTimeout(2_500);
    });
    await other.goto(`/tasks/${instance.id}`); await settle(other); await shot(other, `主观-${size}-3没交时换另一台设备打开`);
    await s.reload(); await settle(s); await shot(s, `主观-${size}-4刷新以后草稿还在吗`);
    await step(`主观-${size}-5连点两下提交`, s, async () => { await s.getByRole("button", { name: "提交", exact: true }).dblclick({ timeout: 8_000 }); await s.waitForTimeout(3_000); });
    const row = await gradeRow(pilot, instance.id).catch((e: Error) => { note(`【没走通】主观 ${size} 没出分 ${e.message.split("\n")[0]}`); return null; });
    note(`主观 ${size} 交了 ${await pilot.db.submission.count({ where: { taskInstanceId: instance.id } })} 份，得分 ${row?.score}/${row?.maxScore}`);
    const t = await onSize(browser, "teacher1@finsim.edu.cn", options);
    await t.goto(`/teacher/instances/${instance.id}`); await settle(t);
    await step(`主观-${size}-6老师批改`, t, async () => {
      await t.getByRole("tab", { name: /提交/ }).click({ timeout: 8_000 }); await settle(t); await shot(t, `主观-${size}-6老师看提交列表`);
      await t.getByRole("button", { name: /查看|批改|评阅/ }).first().click({ timeout: 8_000 }); await t.waitForTimeout(1_000);
    });
    if (row) await api(pilot.teacher.request, "post", `/api/submissions/${row.id}/release`, { released: true });
    await s.goto("/grades"); await settle(s);
    await step(`主观-${size}-7学生看反馈`, s, async () => { await s.getByText(pilot.prefix, { exact: false }).first().click({ timeout: 8_000 }); await s.waitForTimeout(1_200); });
    await Promise.all([s.context().close(), t.context().close(), other.context().close()]);
  });

  test(`模拟对话 ${size}`, async ({ pilot, browser }) => {
    test.setTimeout(6 * 60_000);
    const instance = await createPublished(pilot, { taskType: "simulation", simulationConfig: { scenario: "客户想给孩子攒教育金，不想亏本", openingLine: "我有一笔存款，希望先了解风险。" }, scoringCriteria: criteria });
    const s = await onSize(browser, "student1@finsim.edu.cn", options);
    await s.goto(`/sim/${instance.id}`); await settle(s); await shot(s, `模拟-${size}-1打开`);
    const composer = s.getByPlaceholder(/继续对话/);
    await step(`模拟-${size}-2聊一轮`, s, async () => {
      await composer.fill("我建议先留出六个月应急资金，再分散配置资产并解释期限和风险。", { timeout: 8_000 });
      await s.getByRole("button", { name: /^发送/ }).click({ timeout: 8_000 }); await s.waitForTimeout(3_000);
    });
    await step(`模拟-${size}-3断网发一句`, s, async () => {
      await s.context().setOffline(true); await composer.fill("您大概几年后会用到这笔钱？", { timeout: 8_000 });
      await s.getByRole("button", { name: /^发送/ }).click({ timeout: 8_000 }); await s.waitForTimeout(3_000);
    });
    await s.context().setOffline(false);
    await s.waitForTimeout(1_000); await s.reload(); await settle(s); await shot(s, `模拟-${size}-4恢复网络后刷新`);
    await step(`模拟-${size}-5交卷`, s, async () => {
      if (!await pilot.db.submission.count({ where: { taskInstanceId: instance.id } })) await submitSimulation(s, pilot.db, instance.id);
      await s.waitForTimeout(2_500);
    });
    const row = await gradeRow(pilot, instance.id).catch((e: Error) => { note(`【没走通】模拟 ${size} 没出分 ${e.message.split("\n")[0]}`); return null; });
    note(`模拟 ${size} 得分 ${row?.score}/${row?.maxScore}`);
    const t = await onSize(browser, "teacher1@finsim.edu.cn", options);
    await t.goto(`/teacher/instances/${instance.id}`); await settle(t);
    await step(`模拟-${size}-6老师批改`, t, async () => {
      await t.getByRole("tab", { name: /提交/ }).click({ timeout: 8_000 }); await settle(t);
      await t.getByRole("button", { name: /查看|批改|评阅/ }).first().click({ timeout: 8_000 }); await t.waitForTimeout(1_000);
    });
    if (row) await api(pilot.teacher.request, "post", `/api/submissions/${row.id}/release`, { released: true });
    await s.goto("/grades"); await settle(s);
    await step(`模拟-${size}-7学生看反馈`, s, async () => { await s.getByText(pilot.prefix, { exact: false }).first().click({ timeout: 8_000 }); await s.waitForTimeout(1_200); });
    await Promise.all([s.context().close(), t.context().close()]);
  });

  test(`老师新建任务向导 ${size}`, async ({ pilot, browser }) => {
    test.setTimeout(6 * 60_000);
    const t = await onSize(browser, "teacher1@finsim.edu.cn", options);
    for (const type of ["模拟对话", "测验", "主观题"]) {
      await t.goto(`/teacher/courses/${pilot.courseId}`); await settle(t);
      await step(`向导-${size}-${type}-1选类型`, t, async () => {
        const show = t.getByRole("button", { name: "展开章节", exact: true });
        if (await show.count()) await show.first().click({ timeout: 5_000 });
        await t.getByRole("button", { name: "在课前添加任务", exact: true }).click({ timeout: 8_000 });
      });
      const d = t.getByRole("dialog");
      const next = d.getByRole("button", { name: "下一步", exact: true });
      await step(`向导-${size}-${type}-2基本信息`, t, async () => { await d.getByRole("button", { name: new RegExp(type) }).first().click({ timeout: 8_000 }); await next.click({ timeout: 5_000 }); });
      await step(`向导-${size}-${type}-3没填名称点下一步`, t, async () => { await next.click({ timeout: 5_000 }); await t.waitForTimeout(500); });
      await step(`向导-${size}-${type}-4内容`, t, async () => { await d.getByLabel("任务名称").fill(`${pilot.prefix}-${type}`, { timeout: 5_000 }); await next.click({ timeout: 5_000 }); await t.waitForTimeout(500); });
      await step(`向导-${size}-${type}-5什么都不填点下一步`, t, async () => { await next.click({ timeout: 5_000 }); await t.waitForTimeout(500); });
    }
    await t.context().close();
  });
}

test("没登录、走错门", async ({ pilot, browser }) => {
  const context = await browser.newContext({ baseURL: pilotTarget().baseURL }); const page = await context.newPage();
  for (const path of ["/login", "/register", "/teacher/dashboard", "/no-such-page"]) { await page.goto(path); await settle(page); await shot(page, `没登录-${path}`); }
  await context.close();
  for (const path of ["/teacher/dashboard", "/admin/audit", "/tasks/00000000-0000-4000-8000-000000000000", "/courses/00000000-0000-4000-8000-000000000000", "/no-such-page"]) { await pilot.student.goto(path); await settle(pilot.student); await shot(pilot.student, `学生走错-${path}`); }
  for (const path of ["/dashboard", "/admin/audit", "/teacher/instances/00000000-0000-4000-8000-000000000000", "/teacher/courses/00000000-0000-4000-8000-000000000000"]) { await pilot.teacher.goto(path); await settle(pilot.teacher); await shot(pilot.teacher, `老师走错-${path}`); }
});

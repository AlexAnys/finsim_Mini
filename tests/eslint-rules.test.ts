/** eslint-rules.config.mjs 里每条规则：故意犯一次要拦住，正确的写法不误报 */
import { Linter } from "eslint";
import nextTs from "eslint-config-next/typescript";
import { describe, expect, it } from "vitest";
import plugin from "../eslint-rules.config.mjs";

const typescript = nextTs.find((config) => config.languageOptions?.parser)!.languageOptions;
const hits = (rule: string, code: string) =>
  new Linter().verify(code, [{
    files: ["**/*.tsx"],
    languageOptions: { ...typescript, parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { finsim: plugin as never },
    rules: { [`finsim/${rule}`]: "error" },
  }], "a.tsx").map((m) => m.message);

const CASES: Record<string, { bad: string[]; good: string[] }> = {
  "beijing-date": {
    bad: ["d.toISOString().slice(0, 10)", "new Date().toISOString().split('T')[0]", "d?.toISOString().substring(0, 10)", "d!.toISOString()!.slice(0, 7)"],
    good: ["beijingDate(d)", "d.toISOString()", "text.slice(0, 10)", "JSON.stringify(d.toISOString())"],
  },
  "no-server-local-time": {
    bad: ["now.getDay()", "new Date().getHours()", "d.setHours(0, 0, 0, 0)", "d?.getDate()"],
    good: ["beijingClock(now).getUTCDay()", "now.getTime()", "d.setUTCHours(0)", "map.get(day)"],
  },
  "enter-key-ime": {
    bad: ["if (e.key === 'Enter') send()", "if (e.key === 'Enter' && !e.shiftKey) send()", "if ('Enter' == event.key) send()", "if (e.key !== 'Enter') return"],
    good: ["if (isSendKey(e)) send()", "if (e.key === 'Enter' || e.key === ' ') open()", "if (e.key === 'Escape') close()", "if (kind === 'Enter') x()"],
  },
  "quiz-options-reader": {
    bad: ["const id = o.label ?? o.id", "const text = opt.text || opt.content", "`${(o as Raw).id ?? (o as Raw).label}`", "o?.content ?? o?.text"],
    good: ["quizOptions(raw).map((o) => o.label)", "o.label ?? ''", "a.label ?? b.id", "o.title ?? o.id", "o.id && o.label"],
  },
  "storage-key-needs-user": {
    bad: ["localStorage.setItem('draft', text)", "window.localStorage.setItem(`draft:${taskId}`, text)", "const key = buildKey(taskId); sessionStorage.setItem(key, text)", "function save(key) { localStorage.setItem(key, text) }"],
    good: ["localStorage.setItem(`draft:${userId}:${taskId}`, text)", "localStorage.setItem(keyFor(user!.id), text)", "const key = buildKey(userId, taskId); localStorage.setItem(key, text)", "localStorage.getItem('draft')", "form.setItem('draft', text)"],
  },
  "course-class-name": {
    bad: ["const a = course.class.name", "const a = slot.course.class?.name ?? '全班'", "courses.map((c) => c.class?.name)", "const a = deleteSlot.course?.class?.name"],
    good: ["const a = courseClassLabel(course)", "course.classes.map((cc) => cc.class.name)", "const a = instance.class.name", "const a = ti.class?.name", "const a = course.class?.id"],
  },
  "test-runs-product-code": {
    bad: [
      "it('抄了一份逻辑', () => { const fresh = (age) => age < 5; expect(fresh(3)).toBe(true) })",
      "const src = fs.readFileSync('lib/a.ts', 'utf8'); it('源码里有这句', () => { expect(src).toContain('x') })",
      "import type { A } from '@/lib/a'; it('只用到类型', () => { const a: A = {}; expect(a).toEqual({}) })",
      "import { a } from '@/lib/a'; it('导入了但没用', () => { expect(1).toBe(1) })",
      "it.each([1, 2])('表格 %s', (n) => { expect(n).toBeGreaterThan(0) })",
      "for (const n of [1, 2]) it('自己列的数', () => { expect(n).toBeGreaterThan(0) })",
    ],
    good: [
      "import { a } from '@/lib/a'; it('直接调用', () => { expect(a()).toBe(1) })",
      "const { GET } = await import('@/app/api/x/route'); const call = () => GET(); it('隔着一层', async () => { await call() })",
      "let mod; beforeAll(async () => { mod = await import('../lib/a') }); it('先赋值再用', () => { mod.a() })",
      "import { a } from '@/lib/a'; it.each([[a]])('表格 %s', (fn) => { fn() })",
      "it('用的时候才导入', async () => { const { a } = await import('@/lib/a'); a() })",
      "import { LIST } from '@/lib/a'; for (const { id } of LIST) it('逐个查', () => { expect(id).toBeTruthy() })",
      "import { LIST } from '@/lib/a'; describe.each(LIST)('%s', (item) => { it('逐个查', () => { expect(item).toBeTruthy() }) })",
      "import { a } from '../features/x/server'; it('新功能文件夹', () => { a() })",
      "import { Card } from '@/components/card'; it('渲染组件', () => { render(<Card />) })",
    ],
  },
};

it("每条规则都有正反例子", () => expect(Object.keys(CASES).sort()).toEqual(Object.keys(plugin.rules).sort()));

describe.each(Object.entries(CASES))("%s", (rule, { bad, good }) => {
  it.each(bad)("拦住：%s", (code) => expect(hits(rule, code)).toHaveLength(1));
  it.each(good)("放行：%s", (code) => expect(hits(rule, code)).toEqual([]));
});

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { PLACEHOLDER_TEXT } from "./e2e/infra/ui-checks";

// Audit F5: copy that promises a feature later (「即将上线」「后续版本」…) means a button or tab was drawn before it
// worked. The browser sweep only sees what a page shows on load; this also catches toasts and hidden tabs.
// Each line still in the product is listed (file + the trimmed line) with its audit id; fixing one means deleting it
// here too. Listing lines rather than files keeps a new placeholder in an already-listed file from slipping through.
const KNOWN: Record<string, string> = {
  'app/(student)/courses/[id]/page.tsx: <p className="text-sm text-ink-4">该视图将在后续版本中上线。</p>': "1-3 学生课程页空标签（第 2 批，随 D4）",
  'components/schedule/schedule-hero.tsx: toast.info("导出 iCal 功能即将上线");': "1-6 课表导出 iCal（第 2 批）",
  'components/schedule/schedule-hero.tsx: toast.info("月视图即将上线，目前请使用日历 Tab 查看月视图");': "1-6 课表月视图（第 2 批）",
};

const ROOT = join(__dirname, "..");
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}
// Comments may describe placeholders; only code that can reach a user counts.
const withoutComments = (code: string) =>
  code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{\s*\}/g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

describe("placeholder copy in the product", () => {
  const found: string[] = [];
  for (const file of [...sources(join(ROOT, "app")), ...sources(join(ROOT, "components"))]) {
    const lines = withoutComments(readFileSync(file, "utf8")).split("\n").filter((line) => PLACEHOLDER_TEXT.test(line));
    found.push(...lines.map((line) => `${relative(ROOT, file)}: ${line.trim()}`));
  }

  it("has no new 「即将上线 / 后续版本」 copy", () => {
    const unexpected = found.filter((entry) => !(entry in KNOWN));
    expect(unexpected, `新出现的占位文字（先接上功能或去掉按钮）：\n${unexpected.join("\n")}`).toEqual([]);
  });

  it("lists only placeholders that still exist", () => {
    const fixed = Object.keys(KNOWN).filter((entry) => !found.includes(entry));
    expect(fixed, `这些占位文字已经没有了，请从清单删掉：\n${fixed.join("\n")}`).toEqual([]);
  });
});

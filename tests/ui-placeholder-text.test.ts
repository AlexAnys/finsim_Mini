import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { PLACEHOLDER_TEXT } from "./e2e/infra/ui-checks";

// Audit F5: copy that promises a feature later (「即将上线」「后续版本」…) means a button or tab was drawn before it
// worked. The browser sweep only sees what a page shows on load; this also catches toasts and hidden tabs.
// Each line still in the product is listed with its audit id; fixing one means deleting it here too.
const KNOWN: Record<string, string> = {
  "app/(student)/courses/[id]/page.tsx": "1-3 学生课程页空标签（第 2 批，随 D4）",
  "app/teacher/instances/[id]/page.tsx": "1-2 催交假装已记录（第 1 批）",
  "components/schedule/schedule-hero.tsx": "1-6 课表导出 iCal、月视图（第 2 批）",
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
  const found = new Map<string, string[]>();
  for (const file of [...sources(join(ROOT, "app")), ...sources(join(ROOT, "components"))]) {
    const lines = withoutComments(readFileSync(file, "utf8")).split("\n").filter((line) => PLACEHOLDER_TEXT.test(line));
    if (lines.length) found.set(relative(ROOT, file), lines.map((line) => line.trim()));
  }

  it("has no new 「即将上线 / 后续版本」 copy", () => {
    const unexpected = [...found].filter(([file]) => !(file in KNOWN)).map(([file, lines]) => `${file}: ${lines.join(" | ")}`);
    expect(unexpected, `新出现的占位文字（先接上功能或去掉按钮）：\n${unexpected.join("\n")}`).toEqual([]);
  });

  it("lists only placeholders that still exist", () => {
    const fixed = Object.keys(KNOWN).filter((file) => !found.has(file));
    expect(fixed, `这些文件里已经没有占位文字了，请从清单删掉：\n${fixed.join("\n")}`).toEqual([]);
  });
});

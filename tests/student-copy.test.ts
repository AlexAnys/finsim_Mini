import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 负责人 2026-12-18：学生界面不出现「需要联系老师」。提交后一律是「已提交，等成绩公布」，
 * 批改失败由系统重试，三次都失败才把问题交给老师，学生看不到「批改失败」。
 *
 * 这里扫学生会看到的页面和组件里的文案（教师端、登录和账号设置不在内；注释不算）。
 * 老师手动评分后学生看到什么，由 tests/manual-grade.test.ts 和 tests/e2e/pilot/manual-grading.spec.ts 守住。
 */
const STUDENT_UI = [
  "app/(student)",
  "app/(simulation)",
  "components/course-detail",
  "components/dashboard",
  "components/feedback",
  "components/grades",
  "components/quiz",
  "components/runner",
  "components/simulation",
  "components/states",
  "components/student",
  "components/student-card",
  "components/study-buddy",
  "components/subjective",
];

const TEACHER = "(你的|本班|任课|授课|班级)*\\s*(老师|教师)";
const ASKS_TO_CONTACT_TEACHER = new RegExp(
  `(联系|找|询问|咨询|告诉|告知|通知|请教)(一下)?\\s*${TEACHER}|(向|跟|和|与)\\s*${TEACHER}\\s*(反馈|反映|联系|确认|说明|沟通|询问|咨询)`,
);
const SAYS_GRADING_FAILED = /批改失败|批改未完成|批改暂未完成/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

/** 去掉注释，保留行号 */
function copyLines(file: string): string[] {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ""))
    .split("\n")
    .map((line) => line.replace(/(^|\s)\/\/.*$/, ""));
}

function hits(dir: string, pattern: RegExp): string[] {
  const files = sources(join(process.cwd(), dir));
  expect(files.length).toBeGreaterThan(0);
  return files.flatMap((file) =>
    copyLines(file).flatMap((line, i) => (pattern.test(line) ? [`${file}:${i + 1} ${line.trim()}`] : [])),
  );
}

describe("学生界面的文案", () => {
  it.each(STUDENT_UI)("%s 不让学生去联系老师", (dir) => {
    expect(hits(dir, ASKS_TO_CONTACT_TEACHER)).toEqual([]);
  });

  it.each(STUDENT_UI)("%s 不告诉学生批改失败", (dir) => {
    expect(hits(dir, SAYS_GRADING_FAILED)).toEqual([]);
  });

  it("换一种说法也认得出，正常文案不误报", () => {
    for (const text of ["请联系任课教师", "请联系 老师", "请向老师反馈", "请与任课教师联系", "请告诉老师", "找你的老师问问"]) {
      expect(text).toMatch(ASKS_TO_CONTACT_TEACHER);
    }
    for (const text of ["等老师公布成绩", "向老师提问", "教师还没有发布这个任务", "重要概念请以教材和教师讲解为准"]) {
      expect(text).not.toMatch(ASKS_TO_CONTACT_TEACHER);
    }
  });
});

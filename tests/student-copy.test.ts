import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 负责人 2026-12-18：学生界面不出现「需要联系老师」。提交后一律是「已提交，等成绩公布」，
 * 批改失败由系统重试，三次都失败才把问题交给老师。
 *
 * 这里只扫学生会看到的页面和组件的源码（教师端、登录和账号设置不在内）。
 */
const STUDENT_UI = [
  "app/(student)",
  "app/(simulation)",
  "components/grades",
  "components/quiz",
  "components/runner",
  "components/simulation",
  "components/student",
  "components/subjective",
];

const ASKS_TO_CONTACT_TEACHER = /(联系|找|询问|咨询)(你的|一下)?(任课|授课)?(老师|教师)/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("学生界面的文案", () => {
  it.each(STUDENT_UI)("%s 不让学生去联系老师", (dir) => {
    const files = sources(join(process.cwd(), dir));
    expect(files.length).toBeGreaterThan(0);
    const hits = files.flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, i) => (ASKS_TO_CONTACT_TEACHER.test(line) ? [`${file}:${i + 1} ${line.trim()}`] : [])),
    );
    expect(hits).toEqual([]);
  });
});

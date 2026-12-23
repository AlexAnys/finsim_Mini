/* eslint-disable finsim/test-runs-product-code -- 扫学生会看到的全部文案 */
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
  "app/error.tsx",
  "app/not-found.tsx",
];

/** 接口报错的文案，学生页面会直接弹出来 */
const SHARED_ERRORS = ["lib/api-utils.ts"];

/** 中间允许夹几个字：你的老师、任课教师、王老师…… */
const TEACHER = "[^，。；、,;\"'<>{}]{0,8}?(老师|教师|助教)";
const ASKS_TO_CONTACT_TEACHER = new RegExp(
  `(联系|(?<!查)找|询问|咨询|告诉|告知|请教|求助|问问|反馈给)(一下)?${TEACHER}|(向|跟|和|与)${TEACHER}\\s*(反馈|反映|联系|求助|询问|咨询|说一声|说明情况)`,
);
const SAYS_GRADING_FAILED = /(批改|评分)[^，。；、,;"'<>{}]{0,6}(失败|出错|异常|未完成|没有成功)/;

function sources(dir: string): string[] {
  if (!statSync(dir).isDirectory()) return [dir];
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
  it.each([...STUDENT_UI, ...SHARED_ERRORS])("%s 不让学生去联系老师", (dir) => {
    expect(hits(dir, ASKS_TO_CONTACT_TEACHER)).toEqual([]);
  });

  it.each(STUDENT_UI)("%s 不告诉学生批改失败", (dir) => {
    expect(hits(dir, SAYS_GRADING_FAILED)).toEqual([]);
  });

  it.each(STUDENT_UI)("%s 公布前不说后台批到哪一步", (dir) => {
    // 负责人 2026-12-18：无论批改失不失败，学生看到的都一样，都是交完了、等成绩公布
    expect(hits(dir, /批改中|正在批改|AI 分析|已分析|批改完成|待评估|后台批改/)).toEqual([]);
  });

  it("换一种说法也认得出，正常文案不误报", () => {
    for (const text of ["请联系任课教师", "请联系 老师", "请联系王老师", "请向老师反馈", "请与任课教师联系", "请告诉老师", "找你的老师问问", "问问老师", "反馈给老师", "联系助教"]) {
      expect(text).toMatch(ASKS_TO_CONTACT_TEACHER);
    }
    for (const text of ["等老师公布成绩", "向老师提问", "教师还没有发布这个任务", "重要概念请以教材和教师讲解为准", "查找教师发布的资料", "任务要求和教师说明"]) {
      expect(text).not.toMatch(ASKS_TO_CONTACT_TEACHER);
    }
    for (const text of ["批改失败", "AI 批改未完成", "批改暂未完成", "评分出错", "批改没有成功"]) {
      expect(text).toMatch(SAYS_GRADING_FAILED);
    }
    expect("批改完成，等待公布").not.toMatch(SAYS_GRADING_FAILED);
  });
});

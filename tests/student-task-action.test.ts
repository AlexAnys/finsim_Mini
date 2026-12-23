import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isHandedIn, shouldShowHandedIn, studentProgress, studentTaskAction } from "@/lib/utils/student-task-action";

// 2026-12-23 复查：交过的任务点「结果 / 查看 / 回顾」打开的是空白新卷，限时测验到点会自动交白卷盖掉原来的成绩。
const quiz = { id: "inst", taskType: "quiz", instanceStatus: "published", latestSubmissionId: "sub", canSubmit: true };

describe("交过的任务，按钮去看自己交的那一份", () => {
  for (const studentStatus of ["submitted", "grading", "graded", "failed"]) {
    for (const taskType of ["quiz", "simulation", "subjective"]) {
      it(`${taskType} · ${studentStatus}`, () => {
        const action = studentTaskAction({ ...quiz, taskType, studentStatus });
        expect(action.href).toBe("/grades?focus=sub");
        // 重新作答是单独的入口，不和看结果混在一起
        expect(action.redoHref).toBe(taskType === "simulation" ? "/sim/inst?redo=sub" : "/tasks/inst?redo=sub");
      });
    }
  }
  it("次数用完或任务已结束：没有「再做一次」", () => {
    expect(studentTaskAction({ ...quiz, studentStatus: "graded", canSubmit: false }).redoHref).toBeNull();
    expect(studentTaskAction({ ...quiz, studentStatus: "graded", instanceStatus: "closed" })).toEqual({ href: "/grades?focus=sub", label: "查看结果", redoHref: null });
  });
  it("没公布的不写「结果」", () => {
    expect(studentTaskAction({ ...quiz, studentStatus: "submitted" }).label).toBe("查看");
    expect(studentTaskAction({ ...quiz, studentStatus: "graded" }).label).toBe("结果");
  });
});

describe("从课表、通知进来，或交完刷新，不会又开一份空白卷", () => {
  const published = { status: "published", handIns: { latestSubmissionId: "sub" } };
  it("交过就先停在「你已经交过」；点了「再做一次」才打开新的作答", () => {
    expect(shouldShowHandedIn(published, null)).toBe(true);
    expect(shouldShowHandedIn(published, "sub")).toBe(false);
  });
  it("再做一次交完以后刷新，地址里还是旧编号，又会停下来", () => {
    expect(shouldShowHandedIn({ ...published, handIns: { latestSubmissionId: "sub2" } }, "sub")).toBe(true);
  });
  it("没交过、被老师删掉、老师预览、任务已关闭，都不拦", () => {
    expect(shouldShowHandedIn({ status: "published", handIns: { latestSubmissionId: null } }, null)).toBe(false);
    expect(shouldShowHandedIn({ status: "published" }, null)).toBe(false);
    expect(shouldShowHandedIn({ ...published, status: "closed" }, null)).toBe(false);
  });
  it("两个作答页都在打开作答之前判断", () => {
    for (const file of ["app/(student)/tasks/[id]/page.tsx", "app/(simulation)/sim/[id]/page.tsx"]) {
      const page = readFileSync(file, "utf8");
      expect(page, file).toContain("shouldShowHandedIn(instance, redo)");
      expect(page, file).toContain("<HandedInNotice");
    }
  });
});

describe("没交过的任务，按钮去作答", () => {
  it("没过期写「开始」，过期还能交写「补交」", () => {
    expect(studentTaskAction({ ...quiz, studentStatus: "todo", latestSubmissionId: null })).toEqual({ href: "/tasks/inst", label: "开始", redoHref: null });
    expect(studentTaskAction({ ...quiz, taskType: "simulation", studentStatus: "overdue", latestSubmissionId: null })).toEqual({ href: "/sim/inst", label: "补交", redoHref: null });
  });
});

it("学生端三处任务列表和「最近成绩」都不自己拼作答页地址", () => {
  for (const file of ["components/student/task-row.tsx", "components/dashboard/priority-tasks.tsx", "components/course-detail/section-task-row.tsx", "app/(student)/dashboard/page.tsx"]) {
    expect(readFileSync(file, "utf8"), file).not.toMatch(/`\/(tasks|sim)\/\$\{/);
  }
});

it("课程进度：还在批改、等公布的都算交过；没有任务时是 0", () => {
  expect(["submitted", "grading", "graded", "failed", "todo", "overdue", undefined].map((s) => isHandedIn(s))).toEqual([true, true, true, true, false, false, false]);
  expect(studentProgress([{ studentStatus: "graded" }, { studentStatus: "grading" }, { studentStatus: "todo" }])).toEqual({ total: 3, done: 2, percent: 67 });
  expect(studentProgress([])).toEqual({ total: 0, done: 0, percent: 0 });
});

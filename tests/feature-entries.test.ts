import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FEATURE_CATALOG } from "@/lib/features/catalog";
import { featureEntries, isEntryVisible } from "@/lib/features/entries";

/**
 * 体检 F2：侧边栏、顶栏 AI 按钮、课程页标签由功能目录生成。
 * 这里锁住现在每个角色看到的入口（改目录时这里会提醒），并检查目录里的入口在页面上真有对应内容。
 */

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const labels = (place: Parameters<typeof featureEntries>[0], role: string) => featureEntries(place, role).map((e) => [e.label, e.href ?? e.tab]);

describe("每个角色看到的入口", () => {
  it("学生侧边栏", () => {
    expect(labels("sidebar", "student")).toEqual([
      ["仪表盘", "/dashboard"], ["任务中心", "/tasks"], ["我的课程", "/courses"], ["我的成绩", "/grades"], ["课表", "/schedule"],
    ]);
    // 未登录（角色还没取到）时按学生算，和原来一样
    expect(labels("sidebar", undefined as unknown as string)).toEqual(labels("sidebar", "student"));
  });

  it("老师侧边栏；管理员另有 AI 用量与设置和四个管理页", () => {
    const teacher = [
      ["仪表盘", "/teacher/dashboard"], ["课程管理", "/teacher/courses"], ["任务", "/teacher/tasks"], ["数据洞察", "/teacher/analytics-v2"],
      ["课表管理", "/teacher/schedule"], ["班级管理", "/teacher/groups"], ["AI 备课工具", "/teacher/ai-assistant"],
    ];
    expect(labels("sidebar", "teacher")).toEqual(teacher);
    expect(labels("sidebar", "admin")).toEqual([
      ...teacher, ["AI 用量与设置", "/teacher/ai-workbench"], ["审计中心", "/admin/audit"], ["反馈收件箱", "/admin/feedback"], ["试做功能", "/admin/features"], ["功能使用", "/admin/usage"],
    ]);
    expect(featureEntries("sidebar", "teacher").find((e) => e.key === "teacher_tasks")?.alsoActiveFor).toEqual(["/teacher/instances"]);
  });

  it("顶栏不重复显示 AI 备课工具；学生仍可进学习伙伴", () => {
    expect(labels("topbar", "teacher")).toEqual([]);
    expect(labels("topbar", "admin")).toEqual([]);
    expect(labels("topbar", "student")).toEqual([["学习伙伴", "/study-buddy"]]);
  });

  it("课程页标签", () => {
    expect(labels("teacher_course_tab", "teacher")).toEqual([
      ["课程结构", "structure"], ["已发布的任务", "instances"], ["教学上下文", "contexts"],
      ["学习伙伴提问", "studybuddy"], ["数据分析", "analytics"], ["公告管理", "announcements"],
    ]);
    expect(labels("student_course_tab", "student")).toEqual([["内容", "content"], ["任务", "tasks"], ["成绩", "grades"], ["公告", "announcements"]]);
    expect(featureEntries("student_course_tab", "teacher")).toEqual([]);
  });
});

describe("目录里的入口和页面对得上", () => {
  it("侧边栏和顶栏的入口指向功能自己的地址；课程标签有标签值；同一位置不重复", () => {
    for (const f of FEATURE_CATALOG) {
      for (const e of f.entries ?? []) {
        for (const role of e.roles ?? []) expect(f.roles, f.key).toContain(role);
        if (e.place === "sidebar" || e.place === "topbar") expect(f.routes?.length, `${f.key} 没有地址`).toBeGreaterThan(0);
        else expect(e.tab, `${f.key} 缺标签值`).toBeTruthy();
      }
    }
    for (const role of ["student", "teacher", "admin"]) {
      for (const place of ["sidebar", "topbar", "teacher_course_tab", "student_course_tab"] as const) {
        const list = featureEntries(place, role);
        expect(new Set(list.map((e) => e.href ?? e.tab)).size, `${role} ${place}`).toBe(list.length);
      }
    }
  });

  it("老师课程页：每个目录标签都有内容，标签行不再写死", () => {
    const src = read("app/teacher/courses/[id]/page.tsx");
    for (const t of featureEntries("teacher_course_tab", "teacher")) expect(src).toContain(`<TabsContent value="${t.tab}"`);
    expect(src).not.toMatch(/<TabsTrigger value="/);
  });

  it("学生课程页：每个目录标签都有内容（「内容」是默认）", () => {
    const src = read("app/(student)/courses/[id]/page.tsx");
    for (const t of featureEntries("student_course_tab", "student").filter((t) => t.tab !== "content")) {
      expect(src).toContain(`activeTab === "${t.tab}"`);
    }
    expect(read("components/course-detail/course-hero.tsx")).not.toMatch(/label: "公告"/);
  });

  // eslint-disable-next-line finsim/test-runs-product-code -- 禁止写死入口，等于一条代码规范
  it("侧边栏和顶栏不再写死入口", () => {
    expect(read("components/sidebar.tsx")).not.toMatch(/href: "\//);
    expect(read("components/layout/topbar.tsx")).not.toMatch(/href: "\//);
  });
});

describe("试做开关关掉时入口隐藏", () => {
  it("没有开关的总显示；有开关的只在对这个人打开时显示，还没取到状态时先不显示", () => {
    expect(isEntryVisible({ flag: null }, null)).toBe(true);
    expect(isEntryVisible({ flag: "student_card" }, null)).toBe(false);
    expect(isEntryVisible({ flag: "student_card" }, false)).toBe(false);
    expect(isEntryVisible({ flag: "student_card" }, true)).toBe(true);
  });

  it("入口带上功能的开关", () => {
    const flagged = FEATURE_CATALOG.filter((f) => f.flag && f.entries?.length);
    for (const f of flagged) {
      for (const e of f.entries!) {
        expect(featureEntries(e.place, f.roles[0]).find((x) => x.key === f.key)?.flag).toBe(f.flag);
      }
    }
    // 每个生成入口的地方都经过 FeatureGate
    for (const file of ["components/sidebar.tsx", "components/layout/topbar.tsx", "app/teacher/courses/[id]/page.tsx", "components/course-detail/course-hero.tsx"]) {
      expect(read(file), file).toMatch(/<FeatureGate [^>]*flag=/);
    }
  });
});

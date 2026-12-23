import { describe, it, expect } from "vitest";
import { featureEntries } from "@/lib/features/entries";

describe("Unit B1 r1a · 侧边栏", () => {
  // 体检 F2：侧边栏由功能目录生成，项和文字在 lib/features/catalog.ts 的 entries 里
  const teacherNav = () => featureEntries("sidebar", "teacher");

  it("teacherNav 含 AI 用量与设置 入口（体检 D2 改名）+ 不再含 AI 用量/AI 设置/学生提问", () => {
    expect(teacherNav().find((e) => e.label === "AI 用量与设置")?.href).toBe("/teacher/ai-workbench");
    const labels = teacherNav().map((e) => e.label);
    for (const gone of ["AI 用量", "AI 设置", "学生提问"]) expect(labels).not.toContain(gone);
  });

  it("teacherNav 8 项（体检 D2 改名、D3 加「任务」）", () => {
    expect(teacherNav().map((e) => e.label)).toEqual(["仪表盘", "课程管理", "任务", "数据洞察", "课表管理", "班级管理", "AI 备课工具", "AI 用量与设置"]);
  });
});

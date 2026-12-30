import { describe, it, expect } from "vitest";
import { resolveFeatureByPath } from "@/lib/features/catalog";
import { featureEntries } from "@/lib/features/entries";

describe("Unit B1 r1a · 侧边栏", () => {
  // 体检 F2：侧边栏由功能目录生成，项和文字在 lib/features/catalog.ts 的 entries 里
  const teacherNav = () => featureEntries("sidebar", "teacher");

  it("仅管理员侧边栏显示 AI 用量与设置，老师从 AI 设置进入时仍记录使用", () => {
    expect(featureEntries("sidebar", "admin").find((e) => e.label === "AI 用量与设置")?.href).toBe("/teacher/ai-workbench");
    expect(resolveFeatureByPath("/teacher/ai-workbench?tab=settings", "teacher")?.key).toBe("ai_workbench");
    expect(resolveFeatureByPath("/teacher/ai-workbench", "student")).toBeUndefined();
    const labels = teacherNav().map((e) => e.label);
    for (const gone of ["AI 用量与设置", "AI 用量", "AI 设置", "学生提问"]) expect(labels).not.toContain(gone);
  });

  it("teacherNav 7 项，保留 AI 备课工具", () => {
    expect(teacherNav().map((e) => e.label)).toEqual(["仪表盘", "课程管理", "任务", "数据洞察", "课表管理", "班级管理", "AI 备课工具"]);
  });
});

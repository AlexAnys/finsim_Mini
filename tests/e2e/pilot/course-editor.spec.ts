import { test, expect } from "./fixtures";
import { PHONE } from "../infra/ui-checks";

// 「删除课程」收进「更多」以后：菜单能打开确认框，取消以后页面照常能点
test("delete course sits behind a menu and cancelling leaves the page usable", async ({ pilot }) => {
  const { teacher, courseId, db } = pilot;
  await teacher.goto(`/teacher/courses/${courseId}`);
  await expect(teacher.getByRole("button", { name: "删除课程" })).toHaveCount(0);
  await teacher.getByRole("button", { name: "更多操作" }).click();
  await teacher.getByRole("menuitem", { name: "删除课程" }).click();
  const confirm = teacher.getByRole("alertdialog");
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "取消" }).click();
  await expect(confirm).toBeHidden();
  await teacher.getByRole("button", { name: "编辑课程" }).click();
  await expect(teacher.getByRole("dialog")).toBeVisible();
  expect((await db.course.findUniqueOrThrow({ where: { id: courseId } })).deletedAt).toBeNull();
});

// 手机上目录默认收起，点开能跳到小节；电脑上一直展开
test("course outline is collapsed on phones only", async ({ pilot }) => {
  const { teacher, courseId } = pilot;
  await teacher.goto(`/teacher/courses/${courseId}`);
  const outline = teacher.getByRole("navigation", { name: "课程目录" });
  await expect(outline.getByRole("button", { name: /第一节/ })).toBeVisible();
  await teacher.setViewportSize(PHONE.viewport);
  await expect(outline.getByRole("button", { name: /第一节/ })).toBeHidden();
  await outline.getByRole("button", { name: /课程目录/ }).click();
  await expect(outline.getByRole("button", { name: /第一节/ })).toBeVisible();
});

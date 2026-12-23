import { describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { featureEntries } from "@/lib/features/entries";

const here = fileURLToPath(import.meta.url);
const projectRoot = path.dirname(path.dirname(here));

function readFile(rel: string) {
  return fs.readFileSync(path.join(projectRoot, rel), "utf-8");
}

describe("课程页的标签", () => {
  it("course detail adds the task instances tab between structure and analytics", () => {
    const src = readFile("app/teacher/courses/[id]/page.tsx");

    // 体检 F2：标签行由功能目录生成，顺序在 lib/features/catalog.ts 的 entries 里
    const tabs = featureEntries("teacher_course_tab", "teacher").map((t) => t.tab);
    expect(tabs.slice(0, 3)).toEqual(["structure", "instances", "contexts"]);
    expect(tabs.indexOf("analytics")).toBeGreaterThan(tabs.indexOf("instances"));
    for (const tab of tabs) expect(src).toContain(`TabsContent value="${tab}"`);
    expect(src).toContain("<CourseInstancesTab courseId={courseId} />");
    expect(src).toContain("<CourseContextSourcesTab");
  });
});

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { FEATURE_CATALOG } from "@/lib/features/catalog";
import { API_OWNERS, isFailureOwner, ownerName, ownerOfApi, ownerOfPage } from "@/lib/features/api-owners";

/** 哪个功能坏了，靠这张表说出来：新接口、新页面忘了写归属会在这里失败。 */
const ROOT = join(__dirname, "..");

function find(dir: string, name: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) find(full, name, out);
    else if (entry === name) out.push(full);
  }
  return out;
}

const routeOf = (file: string) =>
  `/${relative(join(ROOT, "app"), file).split(sep).slice(0, -1).filter((p) => !/^\(.+\)$/.test(p)).join("/")}`;
const apiFiles = find(join(ROOT, "app/api"), "route.ts");

describe("接口归属", () => {
  it("每个接口都写了归哪个功能，表里也没有已经删掉的接口", () => {
    expect(Object.keys(API_OWNERS).sort()).toEqual(apiFiles.map(routeOf).sort());
  });

  it("归属都是登记过的功能，而且叫得出名字", () => {
    for (const [route, value] of Object.entries(API_OWNERS)) {
      for (const owner of typeof value === "string" ? [value] : [value.student, value.teacher]) {
        expect(isFailureOwner(owner), route).toBe(true);
        expect(ownerName(owner), route).not.toBe("没认出来的功能");
      }
    }
    expect(ownerOfApi("/api/not-there")).toBe("unknown");
  });

  it("学生和老师共用的接口，按是谁遇到的说是哪个功能，而且接口里传了是谁", () => {
    expect([ownerOfApi("/api/submissions", "teacher"), ownerOfApi("/api/submissions", "student"), ownerOfApi("/api/submissions")]).toEqual(["grading", "student_grades", "student_grades"]);
    expect(ownerOfApi("/api/lms/dashboard/summary", "admin")).toBe("teacher_dashboard");
    for (const [route, value] of Object.entries(API_OWNERS)) {
      if (typeof value === "string") continue;
      expect(readFileSync(join(ROOT, "app", route, "route.ts"), "utf8"), route).not.toContain("handleServiceError(err)");
    }
  });

  it("测验题导入归任务编辑：它只往一个测验里导题（必须带 taskId），入口在任务编辑页；课程资料走 course-knowledge-sources", () => {
    expect([ownerOfApi("/api/import-jobs", "teacher"), ownerOfApi("/api/import-jobs/[id]", "teacher")]).toEqual(["task_editor", "task_editor"]);
    expect(readFileSync(join(ROOT, "app/api/import-jobs/route.ts"), "utf8")).toContain("assertTaskQuestionsWritable(taskId");
    expect(ownerOfApi("/api/lms/course-knowledge-sources", "teacher")).toBe("course_context");
  });

  // eslint-disable-next-line finsim/test-runs-product-code -- 逐个检查全部接口文件
  it("每个接口出了意外错误都会留下记录", () => {
    // 登录由 NextAuth 处理，记在 auth.config.ts 的 logger 里；体检和版本号自己就是给值守看的
    const elsewhere = new Set(["/api/auth/[...nextauth]", "/api/health/ready", "/api/version"]);
    const silent = apiFiles.filter((file) => !elsewhere.has(routeOf(file)) && !/handleServiceError|recordServerFailure/.test(readFileSync(file, "utf8")));
    expect(silent.map(routeOf)).toEqual([]);
  });
});

describe("页面归属", () => {
  it("学生、老师、管理员的每个页面崩掉，都说得出是哪个功能", () => {
    // 只做跳转的页面不会显示内容
    const redirects = new Set(["/", "/teacher", "/admin", "/dashboard"]);
    const lost = find(join(ROOT, "app"), "page.tsx").map(routeOf).filter((r) => !redirects.has(r) && ownerOfPage(r) === "unknown");
    const redirectOnly = lost.filter((r) => {
      const file = find(join(ROOT, "app"), "page.tsx").find((f) => routeOf(f) === r)!;
      return /\bredirect\(/.test(readFileSync(file, "utf8"));
    });
    expect(lost.filter((r) => !redirectOnly.includes(r))).toEqual([]);
  });

  it("带 id 的真实地址、同一地址不同角色", () => {
    const simulation = FEATURE_CATALOG.find((f) => f.key === "simulation")!;
    const real = simulation.routes![0].replace(/\[\w+\]/g, "clx123");
    expect(ownerOfPage(`${real}?a=1`, "student")).toBe("simulation");
    expect(ownerOfPage("/login")).toBe("login");
    // 测验和主观题共用一个地址，不能都算成测验
    expect([ownerOfPage("/tasks/clx123", "student"), ownerOfPage("/tasks/clx123", "teacher")]).toEqual(["task_answer", "task_preview"]);
    expect(ownerOfPage("/nothing/here", "student")).toBe("unknown");
  });
});

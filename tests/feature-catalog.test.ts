import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import {
  AI_USE_LABEL,
  FEATURE_CATALOG,
  PUBLIC_PAGES,
  getCatalogFeature,
  isCatalogAction,
  isClientAction,
  matchRoute,
  resolveFeatureByPath,
} from "@/lib/features/catalog";
import { FEATURES as FLAGS, isServerAction } from "@/lib/features/registry";
import { featureEntries } from "@/lib/features/entries";

/**
 * 功能目录必须和代码对得上：
 * - 每个页面都归到某个功能（新页面忘了登记会在这里失败）；
 * - 代码里写的功能 key 和动作都登记过；
 * - 登记成「页面里的功能」的，代码里确实有记录点。
 */

const ROOT = join(__dirname, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

const SOURCE = ["app", "components", "lib"].flatMap((d) => walk(join(ROOT, d)));
const read = (file: string) => readFileSync(file, "utf8");

function pageRoute(file: string): string {
  const rel = relative(join(ROOT, "app"), file).split(sep).join("/");
  const parts = rel.split("/").slice(0, -1).filter((p) => !/^\(.+\)$/.test(p));
  return "/" + parts.join("/");
}

describe("功能目录本身", () => {
  it("key 唯一、小写加下划线，每个功能有归属页面", () => {
    const keys = FEATURE_CATALOG.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const f of FEATURE_CATALOG) {
      expect(f.key, f.key).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(f.roles.length, f.key).toBeGreaterThan(0);
      expect((f.routes?.length ?? 0) + (f.hostPages?.length ?? 0), `${f.key} 没有 routes 或 hostPages`).toBeGreaterThan(0);
      for (const r of [...(f.routes ?? []), ...(f.hostPages ?? [])]) expect(r, f.key).toMatch(/^\/[a-z0-9\-/[\]]*$/);
      expect(f.name.length, f.key).toBeGreaterThan(0);
      expect(f.usedWhen.length, f.key).toBeGreaterThan(0);
    }
  });

  it("每个试做功能开关都在目录里，标成试做", () => {
    for (const flag of FLAGS) {
      const def = FEATURE_CATALOG.find((f) => f.flag === flag.key);
      expect(def, flag.key).toBeDefined();
      expect(def?.tier).toBe("experiment");
    }
    for (const f of FEATURE_CATALOG.filter((x) => x.flag)) expect(FLAGS.some((x) => x.key === f.flag)).toBe(true);
  });

  it("每个 AI 用途都归到至少一个功能，评审时 AI 费用能对上功能", () => {
    for (const use of Object.keys(AI_USE_LABEL)) {
      expect(FEATURE_CATALOG.some((f) => (f.ai as readonly string[] | undefined)?.includes(use)), use).toBe(true);
    }
  });

  it("同一个地址对同一个角色只归一个功能（按目录顺序取第一个，不能有歧义）", () => {
    for (const role of ["student", "teacher", "admin"]) {
      const seen = new Map<string, string>();
      for (const f of FEATURE_CATALOG) {
        if (!(f.roles as readonly string[]).includes(role)) continue;
        for (const r of f.routes ?? []) {
          expect(seen.get(r), `${role} ${r}: ${seen.get(r)} 和 ${f.key}`).toBeUndefined();
          seen.set(r, f.key);
        }
      }
    }
  });
});

describe("地址认出功能", () => {
  it("按角色区分同一地址", () => {
    expect(resolveFeatureByPath("/sim/abc-123", "student")?.key).toBe("simulation");
    expect(resolveFeatureByPath("/sim/abc-123", "teacher")?.key).toBe("task_preview");
    expect(resolveFeatureByPath("/tasks/abc", "teacher")?.key).toBe("task_preview");
    expect(resolveFeatureByPath("/tasks/abc", "student")).toBeUndefined(); // 测验/主观题在页面里记
    expect(resolveFeatureByPath("/tasks", "student")?.key).toBe("student_tasks");
  });

  it("忽略查询参数和结尾斜杠，段数不同不匹配", () => {
    expect(resolveFeatureByPath("/teacher/courses/c1?tab=x#y", "teacher")?.key).toBe("course_structure");
    expect(resolveFeatureByPath("/teacher/courses/", "teacher")?.key).toBe("teacher_courses");
    expect(resolveFeatureByPath("/teacher/courses/c1/extra", "teacher")).toBeUndefined();
    expect(matchRoute("/teacher/instances/[id]", "/teacher/instances")).toBe(false);
  });

  it("学生打不开老师功能，未登录不认", () => {
    expect(resolveFeatureByPath("/teacher/dashboard", "student")).toBeUndefined();
    expect(resolveFeatureByPath("/admin/usage", "teacher")).toBeUndefined();
    expect(resolveFeatureByPath("/teacher/dashboard", "admin")?.key).toBe("teacher_dashboard");
    expect(resolveFeatureByPath("/dashboard", null)).toBeUndefined();
  });

  it("「打开」总是允许，其他动作要登记", () => {
    expect(isCatalogAction("remind", "open")).toBe(true);
    expect(isCatalogAction("remind", "send")).toBe(true);
    expect(isCatalogAction("remind", "delete")).toBe(false);
    expect(isCatalogAction("nope", "open")).toBe(false);
  });

  it("只由服务端记录的动作先要登记成动作，浏览器不能报", () => {
    for (const f of FEATURE_CATALOG) {
      for (const action of f.serverActions ?? []) expect(isCatalogAction(f.key, action), `${f.key}/${action}`).toBe(true);
    }
    expect(isClientAction("remind", "send")).toBe(false);
    expect(isClientAction("remind", "open")).toBe(true);
    expect(isClientAction("review_release", "release")).toBe(true);
  });
});

describe("目录和代码对得上", () => {
  const pages = walk(join(ROOT, "app")).filter((f) => f.endsWith(`${sep}page.tsx`));

  it("每个页面都归到某个功能（新页面要先登记进 lib/features/catalog.ts）", () => {
    const covered = new Set(FEATURE_CATALOG.flatMap((f) => [...(f.routes ?? []), ...(f.hostPages ?? [])]));
    const missing: string[] = [];
    for (const file of pages) {
      const route = pageRoute(file);
      const src = read(file);
      const redirectOnly = src.includes("redirect(") && !/return\s*\(/.test(src) && src.split("\n").length < 15;
      if (redirectOnly || PUBLIC_PAGES.includes(route)) continue;
      if (![...covered].some((r) => matchRoute(r, route) || r === route)) missing.push(route);
    }
    expect(missing).toEqual([]);
  });

  it("data-usage 写的功能和动作都登记过", () => {
    const bad: string[] = [];
    let count = 0;
    for (const file of SOURCE.filter((f) => f.endsWith(".tsx"))) {
      for (const m of read(file).matchAll(/data-usage="([^"]*)"/g)) {
        count += 1;
        const [feature, action] = m[1].split(":");
        if (!action || !isClientAction(feature, action)) bad.push(`${relative(ROOT, file)}: ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
    expect(count).toBeGreaterThan(0);
  });

  it("服务端写死的使用记录都登记过", () => {
    const bad: string[] = [];
    for (const file of SOURCE.filter((f) => f.endsWith(".ts"))) {
      for (const m of read(file).matchAll(/recordUsage\(\{\s*feature:\s*"([a-z_]+)",\s*action:\s*"([a-z_]+)"/g)) {
        // 目录里的功能：服务端写的动作要标成 serverActions，浏览器才报不了
        const inCatalog = (getCatalogFeature(m[1])?.serverActions ?? []).includes(m[2]);
        if (!isServerAction(m[1], m[2]) && !inCatalog) bad.push(`${relative(ROOT, file)}: ${m[1]}/${m[2]}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("页面里的功能（没有自己的地址）在代码里有记录点", () => {
    const marked = new Set<string>();
    for (const file of SOURCE) {
      const src = read(file);
      if (src.includes("@/lib/usage/track-client")) {
        for (const m of src.matchAll(/"([a-z][a-z0-9_]*)"/g)) if (getCatalogFeature(m[1])) marked.add(m[1]);
      }
      for (const m of src.matchAll(/data-usage="([a-z_]+):/g)) marked.add(m[1]);
      for (const m of src.matchAll(/recordUsage\(\{\s*feature:\s*"([a-z_]+)"/g)) marked.add(m[1]);
    }
    // 学生课程页按目录里的标签记（tabFeature，体检 F2）：没有自己地址的标签都算有记录点
    if (read(join(ROOT, "app/(student)/courses/[id]/page.tsx")).includes("useFeatureOpen(tabFeature(activeTab))")) {
      for (const t of featureEntries("student_course_tab", "student")) if (t.inPage) marked.add(t.key);
    }
    const unmarked = FEATURE_CATALOG.filter((f) => !f.routes?.length && !f.flag && !marked.has(f.key)).map((f) => f.key);
    expect(unmarked).toEqual([]);
  });
});

/* eslint-disable finsim/test-runs-product-code -- 跑的是脚本 new-feature.mjs，并扫全部 features/ */
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { getCatalogFeature } from "@/lib/features/catalog";

/**
 * 体检 F4：一个功能一个文件夹 features/<key>/（说明见 agent_docs/feature-template.md）。
 * - 文件夹名就是功能目录里的 key，有 README.md 和 index.ts
 * - index.ts 只放浏览器也能用的东西，不导出 server.ts、数据库和服务层
 * - 文件夹外只从 @/features/<key> 或 @/features/<key>/server 导入（测试除外）
 * - 新功能模板脚本 scripts/dev/new-feature.mjs 生成的文件满足以上规则
 */

const ROOT = join(__dirname, "..");
const SCRIPT = join(ROOT, "scripts/dev/new-feature.mjs");

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name.startsWith(".")) return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** 检查一个仓库根目录下 features/ 的结构，返回问题列表 */
function folderProblems(root: string, knownKey: (key: string) => boolean): string[] {
  const featuresDir = join(root, "features");
  if (!existsSync(featuresDir)) return [];
  const problems: string[] = [];
  for (const key of readdirSync(featuresDir).filter((n) => statSync(join(featuresDir, n)).isDirectory())) {
    if (!knownKey(key)) problems.push(`features/${key}：功能目录里没有这个 key`);
    for (const file of ["README.md", "index.ts"]) {
      if (!existsSync(join(featuresDir, key, file))) problems.push(`features/${key}：缺 ${file}`);
    }
    const index = join(featuresDir, key, "index.ts");
    if (existsSync(index) && /from\s+["'](\.\/server|@\/lib\/db\/|@\/lib\/services\/)/.test(readFileSync(index, "utf8"))) {
      problems.push(`features/${key}/index.ts：不能导出服务端代码`);
    }
  }
  for (const file of ["app", "components", "lib", "features"].flatMap((d) => walk(join(root, d)))) {
    if (!/\.(ts|tsx)$/.test(file)) continue;
    const rel = relative(root, file).split(sep).join("/");
    for (const m of readFileSync(file, "utf8").matchAll(/from\s+["']@\/features\/([a-z0-9_]+)((?:\/[^"']*)?)["']/g)) {
      const inside = rel.startsWith(`features/${m[1]}/`);
      if (!inside && m[2] !== "" && m[2] !== "/server") problems.push(`${rel}：只能从 @/features/${m[1]} 或 /server 导入，不能导入 ${m[2]}`);
    }
  }
  return problems;
}

const run = (args: string[]) => execFileSync("node", [SCRIPT, ...args], { encoding: "utf8", stdio: "pipe" });

describe("一功能一文件夹", () => {
  it("仓库里的 features/ 符合规则", () => {
    expect(folderProblems(ROOT, (key) => !!getCatalogFeature(key))).toEqual([]);
  });

  it("规则能抓到问题", () => {
    const root = mkdtempSync(join(tmpdir(), "feature-folders-"));
    mkdirSync(join(root, "features/bad_one"), { recursive: true });
    writeFileSync(join(root, "features/bad_one/index.ts"), 'export * from "./server";\n');
    mkdirSync(join(root, "app"), { recursive: true });
    writeFileSync(join(root, "app/page.tsx"), 'import { X } from "@/features/bad_one/components/x";\n');
    expect(folderProblems(root, () => false)).toEqual([
      "features/bad_one：功能目录里没有这个 key",
      "features/bad_one：缺 README.md",
      "features/bad_one/index.ts：不能导出服务端代码",
      "app/page.tsx：只能从 @/features/bad_one 或 /server 导入，不能导入 /components/x",
    ]);
  });
});

describe("新功能模板脚本", () => {
  it("生成说明、校验、业务逻辑、界面文件夹和测试，并打印目录条目", () => {
    const root = mkdtempSync(join(tmpdir(), "new-feature-"));
    const out = run(["budget_coach", "预算教练", "--area", "student", "--flag", "--root", root]);
    for (const file of ["README.md", "index.ts", "schema.ts", "server.ts", "components/.gitkeep"]) {
      expect(existsSync(join(root, "features/budget_coach", file)), file).toBe(true);
    }
    expect(existsSync(join(root, "tests/features/budget_coach.test.ts"))).toBe(true);
    expect(folderProblems(root, (key) => key === "budget_coach")).toEqual([]);
    const server = readFileSync(join(root, "features/budget_coach/server.ts"), "utf8");
    expect(server).toContain('isFeatureEnabled("budget_coach"');
    expect(server).toContain('recordUsage({ feature: "budget_coach", action: "use"');
    expect(out).toContain('{ key: "budget_coach", name: "预算教练", area: "student", tier: "experiment", roles: S,');
    expect(out).toContain('serverActions: ["use"], flag: "budget_coach"');
    expect(out).toContain("lib/features/registry.ts");
  });

  it("key 不合规、已在功能目录里或文件夹已存在时不生成", () => {
    const root = mkdtempSync(join(tmpdir(), "new-feature-"));
    mkdirSync(join(root, "lib/features"), { recursive: true });
    writeFileSync(join(root, "lib/features/catalog.ts"), readFileSync(join(ROOT, "lib/features/catalog.ts"), "utf8"));
    expect(() => run(["Bad-Key", "坏", "--root", root])).toThrow(/key 只能用/);
    expect(() => run(["quiz", "测验", "--root", root])).toThrow(/功能目录里已经有 quiz/);
    run(["fresh_one", "新的", "--root", root]);
    expect(() => run(["fresh_one", "新的", "--root", root])).toThrow(/已经有 features\/fresh_one/);
    expect(existsSync(join(root, "features/quiz"))).toBe(false);
  });
});

#!/usr/bin/env node
// 新功能模板（体检 F4）：一个功能一个文件夹 features/<key>/，说明、校验、业务逻辑、界面放在一起。
// 用法：node scripts/dev/new-feature.mjs <key> <中文名> [--area teacher|student] [--flag] [--root <目录>]
// 只新建文件，不改已有文件；最后打印要加进功能目录（和试做开关）的条目，照着贴进去。说明见 agent_docs/feature-template.md。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const flagIndex = args.indexOf("--flag");
const withFlag = flagIndex >= 0;
if (withFlag) args.splice(flagIndex, 1);
const root = resolve(opt("--root") ?? join(dirname(fileURLToPath(import.meta.url)), "..", ".."));
const area = opt("--area") ?? "teacher";
const [key, name] = args;

function fail(message) {
  console.error(`new-feature: ${message}`);
  process.exit(1);
}
if (!key || !name) fail("用法：node scripts/dev/new-feature.mjs <key> <中文名> [--area teacher|student] [--flag]");
if (!/^[a-z][a-z0-9_]*$/.test(key)) fail(`key 只能用小写字母、数字和下划线，并以字母开头：${key}`);
if (!["teacher", "student"].includes(area)) fail(`--area 只能是 teacher 或 student：${area}`);
const catalogFile = join(root, "lib/features/catalog.ts");
if (existsSync(catalogFile) && readFileSync(catalogFile, "utf8").includes(`key: "${key}"`)) fail(`功能目录里已经有 ${key}`);
const dir = join(root, "features", key);
if (existsSync(dir)) fail(`已经有 features/${key}/`);

const pascal = key.replace(/(^|_)([a-z0-9])/g, (_, __, c) => c.toUpperCase());
const camel = pascal[0].toLowerCase() + pascal.slice(1);
const role = area === "teacher" ? "老师" : "学生";
const today = new Date().toISOString().slice(0, 10);

const files = {
  [`features/${key}/README.md`]: `# ${name}（${key}）

- 是什么：
- 给谁：${role}
- 需求来源：（哪类老师、哪次反馈、日期；不写姓名和联系方式）
- 怎样算用起来：（和功能目录里的 usedWhen 一致）
- 验收：提出的老师怎样算满意
- 开关：${withFlag ? `试做功能，先只开给提出的老师（lib/features/registry.ts，key 相同）` : "不需要"}
- 用到的成绩指标：从 lib/metrics/scores.ts 取，不另算

## 文件

- index.ts：页面和组件从这里导入，只放浏览器也能用的东西（类型、校验、组件）
- server.ts：业务逻辑，路由只调它（权限、开关、使用记录都在这里）
- schema.ts：输入校验（zod）
- components/：界面
- 测试：tests/features/${key}.test.ts；路由和页面仍在 app/ 下，只做转发

## 改动记录

- ${today} 新建
`,
  [`features/${key}/schema.ts`]: `import { z } from "zod";

/** ${name}的输入。路由用 safeParse 校验后再调 server.ts。 */
export const ${camel}InputSchema = z.object({}).strict();
export type ${pascal}Input = z.infer<typeof ${camel}InputSchema>;
`,
  [`features/${key}/index.ts`]: `// ${name}：页面和组件从这里导入。不要在这里导出 server.ts 或数据库代码。
export * from "./schema";
`,
  [`features/${key}/server.ts`]: `import type { ${pascal}Input } from "./schema";
${withFlag ? `import { isFeatureEnabled } from "@/lib/services/feature-flag.service";\n` : ""}import { recordUsage } from "@/lib/services/usage.service";

/**
 * ${name}的业务逻辑。出错时 throw new Error("CODE")，由路由的 handleServiceError 转成中文提示。
 * 操作成功后记一次使用（动作要登记在功能目录的 actions 和 serverActions 里）。
 */
export async function run${pascal}(input: ${pascal}Input, user: { id: string; role: string }) {
${withFlag ? `  if (!(await isFeatureEnabled("${key}", user.id))) throw new Error("FEATURE_OFF");\n` : ""}  void input;
  await recordUsage({ feature: "${key}", action: "use", userId: user.id, role: user.role });
  return {};
}
`,
  [`features/${key}/components/.gitkeep`]: "",
  [`tests/features/${key}.test.ts`]: `import { describe, it } from "vitest";

// 先写测试再实现：正常路径、一个边界情况；有开关的再测「没打开时和改动前完全一样」。
describe("${name}（${key}）", () => {
  it.todo("正常路径");
  it.todo("边界情况");
${withFlag ? `  it.todo("开关没打开时不生效");\n` : ""}});
`,
};

for (const [rel, content] of Object.entries(files)) {
  const target = join(root, rel);
  if (existsSync(target)) fail(`已经有 ${rel}`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  console.log(`新建 ${rel}`);
}

const roles = area === "teacher" ? "T" : "S";
console.log(`
接下来：
1. 把下面这一项加进 lib/features/catalog.ts 的 CATALOG（${area === "teacher" ? "老师" : "学生"}那一段）：

  { key: "${key}", name: "${name}", area: "${area}", tier: "${withFlag ? "experiment" : "standard"}", roles: ${roles},
    summary: "",
    usedWhen: "", routes: [/* 新页面的地址；页面里的功能改写 hostPages */],
    actions: { use: "" }, serverActions: ["use"]${withFlag ? `, flag: "${key}"` : ""} },
${withFlag ? `
2. 在 lib/features/registry.ts 的 DEFINITIONS 加同名开关（见 agent_docs/feature-flags.md），默认关，只开给提出的老师。
` : ""}
${withFlag ? "3" : "2"}. 需要入口就在目录这一项加 entries（侧边栏、课程标签等，见 agent_docs/feature-catalog.md）。
${withFlag ? "4" : "3"}. 把 tests/features/${key}.test.ts 的 todo 写成真测试，再实现。`);

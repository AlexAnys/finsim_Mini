/**
 * 代码里抛的每个错误码，用户看到的都要是说得清的中文，不能是一句「服务器内部错误」。
 * 漏配过四五次。新加错误码时在 lib/api-utils.ts 的 toErrorResponse 里配一句；真的到不了用户那里，写进下面并说明为什么。
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));
import { handleServiceError } from "@/lib/api-utils";

const NEVER_SHOWN: Record<string, string> = {
  SESSION_INITIALIZATION_FAILED: "浏览器里用，页面自己有提示",
  AUTH_SECRET_REQUIRED: "启动时检查服务器配置", AUTH_SECRET_WEAK: "启动时检查服务器配置",
  ADMIN_KEY_REQUIRED: "注册接口自己换成了中文", ADMIN_KEY_WEAK: "注册接口自己换成了中文",
  QUIZ_GRADING_INCOMPLETE: "后台批改，记成批改失败再重试", ATTACHMENT_EXTRACTION_INCOMPLETE: "后台批改，记成批改失败再重试",
  QUIZ_TAGGING_FAILED: "后台打标签", TASK_NOT_QUIZ: "后台打标签",
  FEATURE_NOT_FOUND: "接口自己换成了中文", GRANT_NOT_FOUND: "接口自己换成了中文", SCOPE_INSIGHTS_TIMEOUT: "接口自己换成了中文",
  ROSTER_ACCOUNT_CHANGED: "导入名单逐行记原因", INVALID_PATH: "文件地址被改过，不解释",
};

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : []);

it("抛出的错误码都有中文说明", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const thrown = new Map<string, string>();
  for (const file of [...files("lib"), ...files("app/api"), ...(existsSync("features") ? files("features") : [])])
    for (const [, code] of readFileSync(file, "utf8").matchAll(/new Error\(\s*["`]([A-Z][A-Z0-9_]{3,})(?=["`:])/g)) thrown.set(code, file);
  expect(thrown.size).toBeGreaterThan(100); // 抓不到就是上面的写法过时了

  const missing: string[] = [];
  for (const [code, file] of thrown) {
    const { error } = await handleServiceError(new Error(code)).json();
    if (error.code === "INTERNAL_ERROR" && !(code in NEVER_SHOWN)) missing.push(`${code}（${file}）`);
  }
  expect(missing, "这些错误码会显示成「服务器内部错误」").toEqual([]);
  expect(Object.keys(NEVER_SHOWN).filter((code) => !thrown.has(code)), "已经不用的例外，删掉").toEqual([]);
});

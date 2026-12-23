import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import finsim from "./eslint-rules.config.mjs";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // 我们自己犯过的错，见 agent_docs/lint-rules.md
  { plugins: { finsim } },
  {
    files: ["app/**/*.{ts,tsx}", "components/**/*.{ts,tsx}", "features/**/*.{ts,tsx}", "lib/**/*.{ts,tsx}"],
    // 这四个文件就是大家要用的统一写法
    ignores: ["lib/utils/beijing-date.ts", "lib/utils/send-key.ts", "lib/utils/task-quiz-options.ts", "lib/utils/teacher-courses-transforms.ts"],
    rules: {
      "finsim/beijing-date": "error",
      "finsim/course-class-name": "error",
      "finsim/enter-key-ime": "error",
      "finsim/quiz-options-reader": "error",
      "finsim/storage-key-needs-user": "error",
    },
  },
  {
    files: ["app/api/**/*.ts", "features/*/server.ts", "lib/services/**/*.ts", "lib/ai/**/*.ts"],
    rules: { "finsim/no-server-local-time": "error" },
  },
  {
    files: ["tests/**/*.test.ts"],
    rules: { "finsim/test-runs-product-code": "error" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Harness 内 design mockup .jsx（仅供设计参考，不进 build）
    ".harness/**",
    // Claude Code agent 配置 + git worktrees + 缓存（含 worktree 内 .next）
    ".claude/**",
  ]),
]);

export default eslintConfig;

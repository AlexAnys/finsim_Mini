import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import finsim from "./eslint-rules.config.mjs";

// 还没合并的 PR 正在改这些地方，合并后把对应几行删掉
const waiting = {
  // #118 判断题、#125 模拟对话、#126 课表
  app: ["app/(student)/tasks/[[]id[]]/page.tsx", "components/quiz/quiz-adaptive-runner.tsx", "lib/services/quiz-question-tagger.service.ts",
    "components/simulation/simulation-runner.tsx", "components/simulation/study-buddy-panel.tsx", "components/study-buddy/study-buddy-composer.tsx",
    "lib/services/weekly-insight.service.ts"],
  // #140 删掉或只留真的
  tests: ["ai-assistant-input-fields", "ai-assistant-result-views", "ai-evaluation-prompt-contains-concept-tags", "ai-workbench-tabs", "course-entry-and-ai-draft-ui",
    "course-sb-pending-list", "fix-3-chat-streaming", "fix-4-provider-deadcode", "instance-snapshot-edit-sheet", "instance-snapshot-update", "low-conflict-production-guards",
    "pr-fix-1-batch-a", "pr-fix-3-batch-c", "quiz-publish-payload", "review-filter", "snapshot-edit-sheet-buttons"].map((name) => `tests/${name}.test.ts`),
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // 我们自己犯过的错，见 agent_docs/lint-rules.md
  { plugins: { finsim } },
  {
    files: ["app/**/*.{ts,tsx}", "components/**/*.{ts,tsx}", "lib/**/*.{ts,tsx}"],
    // 这三个文件就是大家要用的统一写法
    ignores: ["lib/utils/beijing-date.ts", "lib/utils/send-key.ts", "lib/utils/task-quiz-options.ts", ...waiting.app],
    rules: {
      "finsim/beijing-date": "error",
      "finsim/enter-key-ime": "error",
      "finsim/quiz-options-reader": "error",
      "finsim/storage-key-needs-user": "error",
    },
  },
  {
    files: ["app/api/**/*.ts", "lib/services/**/*.ts", "lib/ai/**/*.ts"],
    ignores: waiting.app,
    rules: { "finsim/no-server-local-time": "error" },
  },
  {
    files: ["tests/**/*.test.ts"],
    ignores: waiting.tests,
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

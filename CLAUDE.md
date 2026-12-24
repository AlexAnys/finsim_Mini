# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository. The rules every agent follows (branches, checks, tiers, consent) are in AGENTS.md, imported here:

@AGENTS.md

## 行为底线（不可妥协，所有 session / agent 必须遵守）

**按 AGENTS.md 的变更分类选择验证：纯说明文档走正常轻量路径，无须额外申请跳过测试；代码、运行时指令与配置保留完整验证。不得把未完成的检查写成通过。**

## Project Overview

FinSim is a financial education platform for finance courses at Chinese vocational schools and colleges (职业院校). Core loop: teacher creates tasks → students complete them → AI grades → analytics flow back to teacher. All UI text is in Simplified Chinese.

## Harness

要分工并行的大任务才用 coordinator / builder / qa 三角色（`.claude/agents/`，见 AGENTS.md「九」），唯一入口是本 worktree 的 `.harness/current-task.json`，由 `.harness/scripts/task_state.py` 管理；独立 spec、代码指纹、实际运行 SHA、环境与 QA 证据绑定。没有入口时不启动旧 spec.md 的计划。

流程与命令见 `.harness/WORKFLOW.md`。Stop 只做确定性的证据有效性检查，不调用模型，不在讨论/等待用户时阻断，不替代独立 QA。写入报告不会使源码 QA 失效，修改源码会。历史 progress.tsv 保留只读；做完的旧报告、计划、交接、截图已移出工作区（`git show faa487f:<路径>` 可查），截图不入库。新结果使用带锁 JSONL ledger；归档默认预览且不删除原件。

## Commands

```bash
docker compose up postgres -d          # Start PostgreSQL
npx prisma migrate dev                 # Run DB migrations (creates + applies)
npx prisma generate                    # Regenerate Prisma Client (REQUIRED after schema changes)
npm run db:seed                        # Seed test data
npm run dev                            # Dev server (port 3000)
npx tsc --noEmit                       # Type check (application changes)
npm run build                          # Production build
npm run lint                           # ESLint
docker compose up --build              # Full Docker deploy
```

## Test Accounts (after seeding)

- Admin: `admin@finsim.edu.cn` / `password123`
- Teacher: `teacher1@finsim.edu.cn` / `password123`
- Student: `student1@finsim.edu.cn` / `password123` (Class A)

## Architecture

### Three-Layer Pattern

```
Route Handler (app/api/)  →  Service (lib/services/)  →  Prisma (lib/db/)
     ↑ Zod validation            ↑ Business logic           ↑ DB queries
     ↑ Auth guards               ↑ Error throwing           ↑ Type-safe ORM
```

- **Route Handlers**: Thin wrappers. Parse request → call service → return response. No business logic.
- **Services**: All business logic. Throw `new Error("ERROR_CODE")` for known errors (mapped in `lib/api-utils.ts` → `handleServiceError()`).
- **API response format**: Always `{ success: true, data }` or `{ success: false, error: { code, message } }` via helpers in `lib/api-utils.ts`.

### Routing Structure

- `(auth)/` — Login/register (route group, no URL prefix)
- `(simulation)/sim/[id]` — Fullscreen simulation runner (no sidebar, supports `?preview=true`)
- `(student)/` — Student pages (route group, no URL prefix: `/dashboard`, `/tasks/[id]`, `/grades`)
- `teacher/` — Teacher pages (path segment: `/teacher/dashboard`, `/teacher/tasks`, `/teacher/instances`)

### Data Flow: Tasks

```
Task (template) → TaskInstance (assigned to class, has dueAt) → Submission → AI Grading → Score
```

Three task types, each with a dedicated Runner component and config model:

| Type | Config Model | Runner Component | Grading |
|------|-------------|-----------------|---------|
| `simulation` | `SimulationConfig` | `SimulationRunner` | AI evaluates dialogue + rubric |
| `quiz` | `QuizConfig` + `QuizQuestion[]` | `QuizRunner` | Auto + AI for short answer |
| `subjective` | `SubjectiveConfig` | `SubjectiveRunner` | AI evaluates with rubric |

### Auth Pattern

```typescript
// In Route Handlers — always use these, never check session manually
const result = await requireAuth();        // Any logged-in user
const result = await requireRole(["teacher", "admin"]);  // Role-specific
if (result.error) return result.error;
const { user } = result.session;
```

### AI Provider System

Configured via env vars. Default provider + per-feature overrides:
- `AI_PROVIDER` / `AI_FALLBACK_PROVIDER` — default providers
- `AI_SIMULATION_PROVIDER`, `AI_EVALUATION_PROVIDER`, etc. — feature-specific overrides
- Providers: `deepseek` (default), `mimo`, `qwen`, `gemini`, `openai` (all OpenAI-compatible via Vercel AI SDK); per-feature models live in `lib/ai/text-model-policy.json`
- See `.env.example` for full list

### Feature Catalog

每个页面/功能登记在 `lib/features/catalog.ts`（新页面不登记 `tests/feature-catalog.test.ts` 会失败）；打开页面自动记使用，只记谁、何时、哪个功能，不记内容，只有管理员在 `/admin/usage` 看。侧边栏、顶栏 AI 按钮、课程页标签由目录的 `entries` 生成，不要在组件里写死入口。详见 `agent_docs/feature-catalog.md`。新功能用 `node scripts/dev/new-feature.mjs <key> <中文名> [--flag]` 建在 `features/<key>/` 一个文件夹里，见 `agent_docs/feature-template.md`。

### Score Metrics

均分、得分率、低分线（60%）、及格率、分数分布、完成率只在 `lib/metrics/scores.ts` 定义；一个任务按人算，每人取最近一次已批改的有效成绩。不要在页面或服务里另写 `score / maxScore * 100` 或 `< 60`；新增显示成绩指标的地方要加进 `tests/metrics-reconciliation.test.ts`。详见 `agent_docs/metrics.md`。

### DB Field ↔ Frontend Mapping

Runner components use different naming than DB. Mapping happens in `(student)/tasks/[id]/page.tsx`:
- `QuizConfig.timeLimitMinutes` → runner `timeLimit`
- `QuizConfig.mode: "fixed"` → runner `"exam"`, `"adaptive"` → `"practice"`
- `SubjectiveConfig.allowedAttachmentTypes.length > 0` → runner `allowAttachment`
- `AllocationItem` has no `defaultValue`; runner defaults to 0

## Validation scope

Before committing, run `python3 .github/scripts/change_policy.py --base origin/main --working-tree` and do what `AGENTS.md`「变更分类与验证」asks for that class. The application checks below apply to the full path only.

## Workflow (Must Follow)

1. 明确计划与验收，沿用用户已给的授权；范围不清时再澄清。
2. For application changes: run `npx tsc --noEmit` and the required tests; pure docs use the validation scope above.
3. 一个 PR 只做一件可独立验证的事，按风险拆分，不按行数（高风险改动单独成 PR）
4. After editing `schema.prisma`: do all three steps under Prisma Gotchas, restart included
5. List modified files and validation evidence; pure docs record this in the PR without forced `.harness` edits.
6. If unsure, switch to Plan Mode: explore + propose plan before editing.
7. **Model upgrade review** — 每次 Claude 模型升级后，回看 `.claude/agents/` 定义 + Stop/SessionStart hooks + `.harness/` 结构，删掉不再增值的脚手架，在独立 QA 报告记录删/留决策。这是防止 harness 随模型进化持续膨胀的唯一机制。

### Anti-Regression Rules

1. Before modifying function signatures / data structures / API interfaces: search ALL callers, list impact scope, then change
2. Bug fixes: change only the minimal code that caused the bug — no "drive-by" refactors
3. When modifying `lib/services/` interfaces (params, return values): update all callers in the same commit
4. Don't modify files outside the current task scope unless explicitly confirmed
5. 同一失败重复出现时记录现状和证据，回根因/计划，不做无意义的固定轮数迭代。

### Bug Fix Rule

- **Fix root causes, never bypass**: trace the failing code path, repair it, verify the original path works. Workarounds (e.g. replacing `router.push` with `window.location.href`) are not fixes.
- 若走不通，做结构化根因追查（有 gstack `/investigate` 就用，没有就按复现 → 定位 → 验证假设的步骤手工做），不用 workaround。
- 同一种错会在别处再犯的，修完按 `agent_docs/lint-rules.md` 做成自动检查；机器拦得住的不再写进文字规则。

### Code Standards

- All UI text in Simplified Chinese; error messages returned to frontend must be Chinese
- Validation: Zod with `safeParse()` always, schemas in `lib/validators/` or inline in Route Handler
- Never edit migration files manually; production applies them with `npx prisma migrate deploy`
- Imports: `@/` alias points to project root

### Prisma Gotchas

- **⚠️ CRITICAL — 已多次导致 500 错误**: 编辑 `schema.prisma` 后，必须执行完整三步：`npx prisma migrate dev` → `npx prisma generate` → **杀掉并重启 dev server**。仅 generate 不够，运行中的 dev server 内存里缓存了旧 client，新的 model/relation 会导致运行时 500 错误，而 `tsc --noEmit` 不会报错。**在完成所有代码改动之后、告知用户"完成"之前，必须重启 dev server 并验证页面能正常加载。**
- Every nested relation referenced in frontend (e.g., `task.analytics`, `task.chapter`) **must** be explicitly included in the Prisma query's `include`
- `npx tsc --noEmit` passes even when Prisma runtime fields are wrong — always verify queries actually run（真加载页面验证：本地预览槽位或 pilot 浏览器测试）
- When adding `include`/`select` fields, verify the field name exists in `schema.prisma`

### Testing Strategy

- Service layer: at least one happy path + one edge case per public method
- API layer: every endpoint has a sign-in check that `.github/scripts/tests/test_api_guards.py` recognises and a row in `tests/e2e/pilot/outsiders.spec.ts` saying who may use it (CI fails without either); both only cover access, so the endpoint's behaviour still needs its own test
- After each milestone: create smoke tests verifying core end-to-end flows
- Smoke tests are never deleted — all sessions must ensure they pass
- TDD: write test → confirm failure → write implementation → test passes — never modify tests to accommodate implementation

## CI/CD & Deployment

- 仓库：GitHub `AlexAnys/finsim_Mini`（公开）
- 分支、PR、检查、staging、撞车、哪些要先问负责人、谁能合并：一律按仓库根目录 `AGENTS.md`，所有 agent（Claude / Codex / 其他）都要遵守。绝不直 push main，不关闭或绕过保护
- 部署细节：`agent_docs/deployment.md`

## 内部反馈任务（finsim-feedback → PR）

> 老师反馈经飞书机器人整理成私有仓库 `AlexAnys/finsim-feedback` 的 issue，云端任务据此在本仓库改代码、开 PR。

**档位**按 AGENTS.md「十二」定，再和 issue 上 Hermes 初判的 `hermes-tier:N` 比，取更高的。门禁读不到私有 issue，所以要落到本仓库 PR 的标签上：第二档加 `tier-2`，第三档加 `tier-3`；碰评分、权限的修补类先走独立审查，不手加 `tier-2`（加了就锁在第二档）。哪一档都先改、先提 PR，要负责人定的只是合并，并在反馈 issue 打 `needs:yangsen`。issue 记明是负责人本人提的，按 AGENTS.md「十」：成绩、评分先核实方向再动手；做完由审查的那个 agent 合并并管到底，不打 `needs:yangsen`，合不了的照样打并写明卡在哪。要改合并规则的不在这条线做，在 issue 写明并打 `needs:yangsen`。新功能和学生看得到的改动放在功能开关后面，合并后先只对提需求的人打开。

- 写代码的 agent 不批准、不合并自己的 PR，不改 merge-gate 和分支规则，不碰生产数据，不对外发信息。
- 非代码事项（改某个学生的线上数据、联系人）只在 issue 评论「需要 Yangsen 处理」并打 `needs:yangsen`。

**公开仓库隐私**：本仓库公开。PR 标题、描述、提交信息、代码注释、测试数据里不写任何学生信息（代号以外的姓名、学号、班级成员信息都不写），不抄老师原话；只写功能改动，并链回私有 issue：「来自内部反馈 finsim-feedback#<号>」。需求原文只留在 finsim-feedback。

**流程**：从最新 `origin/main` 切 `feedback/<issue号>` 分支；开工给 issue 打 `claude:working`，结束时去掉，并在 issue 写 PR 链接、档位和理由。有疑问仍按最合理的理解先做，同时在 issue 评论写问题并打 `question:open`。其余照 AGENTS.md 标准任务流和「十」「十一」「十二」。

## CLAUDE.md 维护原则

- 精心维护，只放每个 session 都需要知道的信息
- 详细的专题文档放 `agent_docs/` 目录，CLAUDE.md 中仅放摘要 + 引用路径

## Compact Instructions
- When compacting, preserve: list of modified files, commands run, failing tests, and the current TODO.

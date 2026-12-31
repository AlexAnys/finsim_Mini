# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository. The rules every agent follows (branches, checks, consent) are in AGENTS.md, imported here:

@AGENTS.md

## Project Overview

FinSim is a financial education platform for finance courses at Chinese vocational schools and colleges (职业院校). Core loop: teacher creates tasks → students complete them → AI grades → analytics flow back to teacher. All UI text is in Simplified Chinese.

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

All text AI uses DeepSeek with one model, set only in `lib/ai/text-model.ts` (no env vars, no teacher setting). `.env` holds keys and URLs only; speech and OCR have their own settings (MiMo / Qwen). See `.env.example`.

### Feature Catalog

每个页面/功能登记在 `lib/features/catalog.ts`（新页面不登记 `tests/feature-catalog.test.ts` 会失败）；打开页面自动记使用，只记谁、何时、哪个功能，不记内容，只有管理员在 `/admin/usage` 看。侧边栏、顶栏 AI 按钮、课程页标签由目录的 `entries` 生成，不要在组件里写死入口。详见 `agent_docs/feature-catalog.md`。新功能用 `node scripts/dev/new-feature.mjs <key> <中文名> [--flag]` 建在 `features/<key>/` 一个文件夹里，见 `agent_docs/feature-template.md`。

### Score Metrics

均分、得分率、低分线（60%）、及格率、分数分布、完成率只在 `lib/metrics/scores.ts` 定义；一个任务按人算，每人取最近一次已批改的有效成绩。不要在页面或服务里另写 `score / maxScore * 100` 或 `< 60`；新增显示成绩指标的地方要加进 `tests/metrics-reconciliation.test.ts`。详见 `agent_docs/metrics.md`。

### DB Field ↔ Frontend Mapping

Runner components use different naming than DB. Mapping happens in `(student)/tasks/[id]/page.tsx`:
- `QuizConfig.timeLimitMinutes` → runner `timeLimit`
- `QuizConfig.mode: "adaptive"` → `QuizAdaptiveRunner`; anything else → `QuizRunner` with mode `"exam"`
- `SubjectiveConfig.allowedAttachmentTypes.length > 0` → runner `allowAttachment`
- `AllocationItem` has no `defaultValue`; runner defaults to 0

## Workflow (Must Follow)

1. 明确计划与验收，沿用用户已给的授权；范围不清时再澄清。
2. 一个 PR 只做一件可独立验证的事，按风险拆分，不按行数（高风险改动单独成 PR）
3. If unsure, switch to Plan Mode: explore + propose plan before editing.
4. **Model upgrade review** — 每次换写代码的模型后，回看这些规则、agent 说明和 hook，删掉不再增值的，删了什么、留了什么写在 PR 里。再数一遍审查提过几处要改的：连着两周一处都没有，才提议少查一道，而少查是放宽把关，照 AGENTS.md「十」第 3 条问负责人。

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
- 改界面先看 `agent_docs/ui.md`：用哪些颜色、小字的底线、什么时候先出几版给负责人挑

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

## CLAUDE.md 维护原则

- 精心维护，只放每个 session 都需要知道的信息
- 详细的专题文档放 `agent_docs/` 目录，CLAUDE.md 中仅放摘要 + 引用路径

## Compact Instructions
- When compacting, preserve: list of modified files, commands run, failing tests, and the current TODO.

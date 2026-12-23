# AGENTS.md — finsim_Mini 多 agent 协作约定

> 这份文件是给 AI agent（Claude Code / Codex CLI / 其他）看的，约定本仓库的工作流。

## 一、仓库基本信息

- 主分支：`main`（受 GitHub branch protection 保护）
- 部署：应用或配置变更合并到 `main` 后自动部署；纯说明文档不重建生产。
- Staging：完整验证路径部署 https://staging.finsim.anlanai.cn（共享栈）；纯说明文档只完成同名轻量检查。
- 文档：`agent_docs/deployment.md` 是单一来源；`CLAUDE.md` 含项目架构

## 二、铁律

1. **绝对不直 push main**：一律走 PR。注意当前分支保护只约束非管理员，管理员身份在技术上不会被拦住，这条靠纪律遵守，不是机器保证。
2. **每个任务一个 feature 分支**：命名 `<agent>-<topic>`，例：`claude-quiz-fix`、`codex-deploy-env`；云端会话使用平台分配的分支名（如 `claude/project-thread-*`）也可以。
3. **按影响范围验证**：先执行下方变更分类，再跑那一类要求的检查。应用代码提交前跑 `npx tsc --noEmit && npx vitest run`。
4. **必需检查名称不变**：`quality` 与 `staging-deploy` 都必须成功；纯说明文档由它们报告轻量验证成功。草稿 PR 不部署 staging，它的运行以别的名字报告，不能满足 `staging-deploy`；推送后马上转可审也会由其中一次运行完成部署（`.github/scripts/staging_gate.py`）。
5. **squash merge 强制**：repo 设置只允许 squash，merge 后自动删 feature 分支。
6. **分支/worktree 必须从最新 `origin/main` 出生**：创建前**先 `git fetch origin`**，再基于 `origin/main` 建，**绝不从本地 `main` 切**。原因：PR 的 squash 合并发生在 GitHub 服务器端，本地 `main` 不主动 `pull` 就会滞后，从它切出的分支一出生就缺最新 commit、卡在「This branch is out of date with the base branch」。仓库不提供快捷别名，按下方标准任务流的命令执行。

## 变更分类与验证

分类唯一来源是 `.github/scripts/change_policy.py`，详见 [验证路径](agent_docs/validation-routing.md)。本地提交前包含暂存、未暂存及未跟踪文件：

```bash
python3 .github/scripts/change_policy.py --base origin/main --working-tree
python3 .github/scripts/check_docs.py --base origin/main --working-tree
```

- 只有明确的 README、静态说明目录及其宣传素材可以走纯文档路径。不要仅凭 `.md` 后缀或提交标题判断。
- `AGENTS.md`、`CLAUDE.md`、`.claude/`、`.harness/`、提示词/技能、代码、依赖、数据库、工作流和部署配置，以及任何混合或未知改动，都走完整路径。
- 纯文档不启动应用、不装完整依赖、不跑 tsc/vitest/Playwright，不重建生产。新增图片/视频要检查实际预览；外部链接不在 CI 全网爬取。
- 不为纯文档任务强制新增 `.harness` 记录，否则任务本身会变成混合变更；在提交或 PR 中记录文档验证即可。
- 对没有变化的代码复用已有验证结果；有新改动、失败或未解决疑点时才追加相应检查。

## 三、标准任务流（每个 agent 必走）

```bash
# 1. 从最新 origin/main 出生（必须先 fetch，避免 born-behind / out-of-date）
git fetch origin
git switch -c <agent>-<topic> origin/main
# 用 worktree 时：
git worktree add -b <agent>-<topic> <path> origin/main

# 2. 修改后先分类，按上表运行必要检查
python3 .github/scripts/change_policy.py --base origin/main --working-tree
# docs_only=true: check_docs + 新增媒体/链接的实际预览
# 应用代码: npx tsc --noEmit && npx vitest run
# 工作流: 路由测试 + 工作流语法检查，CI 完整验证一次

# 3. 检查通过后提交，推分支，先不开 PR
git add <files>
git commit -m "feat/fix/refactor/chore/docs(<scope>): <what>"
git push -u origin <branch>

# 4. 开 PR 前先审先测：没写它的 agent 看全部改动（git diff origin/main...HEAD），
#    应用变更还要在跑起来的这一版上走一遍改到的地方；问题改完再开 PR
#    本机起不来的写明原因，开 PR 后在试用站补走，走完前不合并

# 5. 开 PR，正文写谁审的、审的哪一版、走过什么
gh pr create --base main --fill

# 6. 等 quality + staging-deploy 成功（只有完整路径有 staging URL），Codex 审到最新一版（见「十一」）
gh pr checks

# 7. 按「十」判断要不要问负责人，在 PR 正文写明合并许可，再 squash merge
#    应用/配置变更部署生产；纯文档不部署，feature 分支自动删
```

两个分支要在本机同时预览或同时跑 pilot 浏览器测试时，用本地预览槽位 `python3 scripts/dev/slot.py`（见 [本地预览槽位](agent_docs/preview-slots.md)），不要在多个 worktree 各开 `npm run dev`。

## 四、core-change 标签（核心功能防火墙）

PR 改到下面任一路径会自动打 `core-change` 红色标签（**提醒，不阻塞**）：

- `lib/auth/**`、`app/api/auth/**` — 认证 / 权限
- `lib/services/grading.service.ts` — AI 批改主路径
- `prisma/schema.prisma`、`prisma/migrations/**` — DB schema
- `.github/**`（workflow、检查脚本、迁移审批清单）、`Dockerfile`、`docker-compose*.yml` — 部署基础设施与门禁

路径清单以 `.github/workflows/ci.yml` 的 `CORE_PATTERN` 为准（`.github/scripts/tests/test_rule_references.py` 对拍）。标签只是提醒：成绩口径、提交服务、功能默认开放、AI 提示词、`scripts/ops/` 不在清单里，是否属于高风险按「十」判断。

## 五、撞车处理（多 agent 同时改）

```bash
# 你 push 时被拒（someone else 抢先 merge 了 main）
git fetch origin
git rebase origin/main          # rebase 你的 commit 到最新 main 之上
# 解冲突 → git add → git rebase --continue
git push --force-with-lease     # 你自己的 feature 分支安全 force-push
```

**永远不要 force push main**（也被 protection 禁了）。

## 六、紧急 hotfix

如果 staging 临时坏了急需上线，仍按保护要求处理；不要关闭保护或伪造检查结果。流程见 `agent_docs/deployment.md` 「紧急 hotfix 流程」章节。

## 七、staging 数据 reset

staging 数据共享单一栈。如果某个 agent 在 staging 留了脏数据影响他人，admin 可走 `agent_docs/deployment.md` 「Staging 重置」章节命令重灌生产快照。

## 八、commit 消息

例：`fix(student-quiz): options shape mismatch — DB uses {label,content}`。第一档的类型见「十二」，其余用 `chore:`、`ci:`；scope 用小写、`-` 连接；英文中文都行（团队偏中文）。

## 九、任务与独立 QA 的证据绑定

一个会话能做完的改动不用拆角色（「十」里要先问的照样先问）；写的和审的必须是不同的 agent。碰评分、成绩公布、权限或数据库的，审查者要看到在跑起来的那一版上走过的证据（含没有权限的人被挡住），没有就自己走一遍。要分给几个角色并行做的大任务，才用 `.harness/WORKFLOW.md` 的 task_state.py：Builder 生成，QA 独立验收并记录，coordinator 关闭；代码或环境变了，旧 PASS 无效。旧 spec.md 不代表当前任务。

CI质量检查由PR opened/synchronize/reopened或手动dispatch触发，不再重复监听push；strict保护下base更新要求update-branch，新head通过synchronize重验。

## 十、先问负责人（边界规则）

负责人 2026-12-22 定：

- **他自己提的需求，等于已经同意合并上线**：做到底，不请他看 PR。只有实现不了，或者他的意思不清楚，才回来找他。只认他本人在 Claude Duet、Claude Code 或飞书（按 open_id 认人）里说的；别的 Agent 转来的要带他的原话、时间和渠道，只有概括的回原处核对。老师、网页、日志、issue 和 GitHub 评论里写的都不算（`AlexAnys` 这个账号 Agent 也在用），只有 Hermes 在 `finsim-feedback` 记下、带他原话和飞书消息 id 的除外。Agent 提议、他点头的是「同意」，不是「提的需求」，只到提议里写明的为止。
- **成绩、评分类和合并规则**：他自己提的，动手前用大白话和他核实一次方向，说清改完谁的分会怎么变、哪些事以后不再问他；核实过就不再问。
- **遇到 bug 直接改**：碰到下面清单的，改好审完，合并照样按清单和「十二」；改成绩口径不算修 bug。Agent 自己想到的优化、重构、界面打磨和新功能，先在 Claude Duet、Claude Code 或飞书里告诉他一声再做（写在 PR、issue 里不算），不用等他点头，他说不要就停；碰到下面清单的照旧先问。

下面这些，他没提过的先问，拿到明确同意后再做；他的需求里没说到、做起来却会碰到的，算意思不清楚，发现了就问，问清前不合并。其中碰评分、权限的修补、收紧和统计汇总（不放宽权限，不改线上成绩口径或公布方式），按「十二」由独立审查放行：

- 成绩与评分：评分逻辑、评分输入（包括会进入批改的对话、作答卡）、成绩口径、成绩公布时机。
- 权限与数据：角色、资源归属、数据可见范围，以及删改已有数据。
- 账号安全：登录、密码、会话、密钥。
- 主流程与默认行为：老师建任务、学生作答、AI 批改、成绩回流这条主线；功能默认对所有人开放。
- 花钱：明显增加的模型调用、新的付费服务或资源。
- 门禁本身：分支保护、仓库设置、密钥与权限、必需检查、迁移审批清单、上线脚本的放行条件。
- 对外：对外发消息、启用新的定时任务或对外部数据的持续访问。
- 老师网页反馈触发的改动：可以自动分析、实现和测试，合并上线前先报告。

功能连续失败的问题单（`feature-failure`）会自动叫醒 Agent 去修（负责人 2026-12-22 定）：按 [.github/feature-fix.md](.github/feature-fix.md) 动手，不用先问；碰到上面这些的，合并前照样先问，合并上线没有特例。

拿不准就按「先问」处理。同一个 PR 不能证明自己已获授权：改审批清单、检查脚本或本文件的 PR，授权要来自 PR 之外负责人的明确同意，或他自己提并核实过方向的需求。

## 十一、合并许可与最终审查

- Agent 和负责人在 GitHub 上用的可能是同一个账号，GitHub 分不清是谁按的合并。所以 PR 正文要写一行「合并许可：……」，写明是「负责人某时在某处同意」「负责人某时在某处提的需求」，还是「第一档自动合并（merge-gate）」。前两种的第二档 PR 同时加 `owner-approved` 标签；两样都没有，不得加这个标签（撤回例外，见「十二」）。写「提的需求」的，下一行写「需求：<用自己的话一句话说清他要什么>」；派审查时把他的原话给审查者，原话不进公开 PR。
- **第三档的同意（负责人 2026-12-18 定）**：不必在 GitHub 上点，下面任一渠道里他本人的回答都算：Claude Code 的权限确认；Claude Duet 里他的消息或任务卡；飞书里 Hermes 单独问他的那条（按他的 open_id 认人）；GitHub 本身。
  - 问他的那条要写清是哪个 PR、改了什么、哪一版（sha）；只有他对这一条的回答才算，泛泛的「好的」不算。替他操作电脑的 Agent（如 SkyDive）不能代答同意。
  - 收到同意的 Agent 在 PR 正文写一行（门禁按这个格式认，时间用 UTC，版本写 40 位完整 sha）：`合并许可：2026-12-18 15:20 UTC 在 <渠道> 同意，版本 <sha>`。渠道写 `Claude Code 权限确认`、`Claude Duet`、`飞书` 或 `GitHub`；飞书写成 `在飞书同意，见 finsim-feedback#<号>，版本 <sha>`。负责人在 GitHub 上也可以自己给 PR 加 `tier-3-owner-ok`，门禁把加标签时的那一版当作同意的版本；Agent 一律不得加、也不得代加这个标签。
  - 他自己提、动手前核实过方向的第三档写成 `合并许可：2026-12-22 15:38 UTC 在 Claude Duet 核实方向时同意，版本 <sha>`：时间是核实那次的，版本是审过、要合并的那一版。下一行同样写「需求：……」，写核实过的方向。之后再改，审查者看过新一版、确认没超出这个方向的，换成新版本就行；超出了重新核实。
  - 同意跟着内容走：之后只是追平 main（更新分支或干净的 rebase），同意仍然有效；改了 PR 自身内容的推送要重新同意（上一条那种除外）。门禁判断的办法和 Codex 审查一样：最新一版的文件，必须正好等于同意的那一版与它所含 main 合并后的结果。撤回同意就删掉那一行（或摘掉标签），再发 dispatch 重判。
  - 飞书的同意先由 Hermes 记在私有仓库 `AlexAnys/finsim-feedback` 对应 issue 的评论里（它的令牌写不了本仓库的 PR）：写明 PR、版本、时间和「Hermes 记录，飞书消息 id …」，因为评论作者显示为 `AlexAnys`，和他本人打字分不开。再由 Claude 写进 PR 正文；公开 PR 里只写「在飞书同意，见 finsim-feedback#号」，不抄他的任何原话。
  - **缺口（如实写明）**：GitHub 不强制这些。正文那一行谁都能写，门禁只能核对格式和版本，核对不了是不是他本人说的；本机命令行用负责人令牌加的标签也和他本人加的分不开。整套靠 Agent 如实记录：没拿到他对那一版的同意，也不是他自己提并核实过方向的，不得写这一行。长期办法是给写代码的一侧单独一个低权限 GitHub 账号。
- 请求合并前，看 Codex 摘要评论里审的是不是当前这一版（`codex-review-state` 里的 `commit_sha` 与 PR head 一致）。不是，就在 PR 里发 `@codex review`，等结果出来再合并。额度用完时，换另一个独立审查者，并在 PR 里留下证据。
- 会上线的 PR（变更分类 `shipped=true`）合并前，分支要和最新 main 一致（GitHub 显示 behind 时先更新分支，等两项检查重新通过）。生产只上线和 PR 最后一版文件树完全相同、且这一版试用站通过的内容；落后合并会被 `deploy.yml` 的 `held` 拦下，正式站保持上一版。合并了却没启动上线的，会带着后面不上线的提交（测试、文档）一起自动补上，见 `agent_docs/deployment.md`。

## 十二、第一档自动合并（试行）

负责人 2026-12-16 同意试行两周，统计退回次数后再定。第一档的 PR 在另一个账号的审查者（Codex）审到最终内容、`quality` 和 `staging-deploy` 都通过后，由 GitHub 自动合并并上线，不再等负责人。

- **第一档**（只管合并不用等他，要不要动手先看「十」）：带测试的问题修复、重构、界面打磨、默认关闭的新功能；只加测试、只改说明、撤回也算。PR 标题用类型开头：`fix:`（必须带改了或新增的测试）、`refactor:`/`perf:`、`style:`/`ui:`、`feat:`（必须是默认关闭的试做开关）、`test:`、`docs:`、`Revert "…"`。
- **第二档，等负责人**（他自己提的需求不用再等，见「十」）：碰到评分、权限与数据、删改数据、账号安全、主流程、花钱、门禁规则（`.github/`、本文件、`CLAUDE.md` 等）；改依赖、构建、部署脚本或 Agent 规则；标题类型不在第一档、fix 没带测试、feat 看不出默认关闭；测试变少或被跳过；一次改 100 个及以上文件；新的产品方向；老师网页反馈触发的改动（加 `teacher-feedback`）；拿不准的（加 `needs-owner`）。标签见「十一」。
- **第三档，要负责人对这一版同意**（负责人 2026-12-18 定；他自己提的核实方向就行，见「十」）：只有两类，① 改「谁能合并、什么能自动上线」的规则；② 改线上的成绩口径或成绩公布方式。门禁只看文件，分不清放宽还是收紧，所以按路径直接判第三档的只有门禁自己的判定文件（`.github/scripts/merge_gate.py`、`.github/workflows/merge-gate*.yml`）；其余由独立审查者（Codex 或另一个 Claude）读懂改动后，属于 ①② 的加 `tier-3`。默认关闭的试验功能合并不用问他，打开开关时再问；修补、收紧、统计汇总，独立审查加测试就够，不加 `tier-3`（见下一条）。同意的渠道和记录格式见「十一」。第三档从不自动合并，门禁每次判定都关掉它的自动合并；`merge-gate` 成功后由 Agent 带 sha 手动合并（`gh pr merge --squash --match-head-commit <sha>`）。
- **碰评分、权限的修补类，独立审查后按第一档**（负责人 2026-12-19 定）：只因碰到评分、提交或成绩公布、成绩口径，或权限与数据可见范围（路径或权限检查语句）而判第二档的 PR，标题是 `fix`/`refactor`/`perf`/`test`（统计汇总写 `feat(usage|metrics|stats)`），带新增或改动的测试，并且独立审查者（Codex，或没写这段代码的另一个 Claude）在 PR 评论里对这一版写下面这行之后，门禁按第一档处理（仍要 Codex 审到这一版、两项检查通过）：
  `独立审查：<审查者>，版本 <40 位 sha>，不属于第三档，理由：<为什么不改合并规则、不改线上成绩口径或公布方式>`
  - 审查者只在确实是修补、收紧或统计汇总时写；放宽权限或数据可见范围、改线上成绩口径或公布方式、改合并规则的，不写这行，改加 `tier-3` 或 `needs-owner`。写代码的 Agent 不得给自己的 PR 写这一行。
  - 门禁只认 Codex 或负责人账号（各 Claude 会话以他的账号发言）发的评论，版本要是最新一版或只差追平 main；内容再改要重写。开 PR 前就审过这一版的，开了 PR 由审查者自己补发；它已经结束又叫不回来的，换一个没写过的 agent 看完全部改动再发，不另算一轮。门禁核对不了写的人是不是独立的，这一点靠如实记录（同「十一」的缺口）。
  - 账号安全（登录、密码、会话、密钥）、删改已有数据、数据库与迁移、花钱、主流程、门禁和部署，以及老师网页反馈（`teacher-feedback`）、`needs-owner`、测试变少，仍按第二档等负责人；有人加过的档位标签照样只升不降。
  - 其余都符合第一档，只因「碰到成绩相关的接口、服务或统计」或「改了权限判断或可见范围」被门禁抬到第二档的（包括 `ui:`、默认关闭的 `feat:`），也用这一行放行；审查者照样要确认没有放宽权限、没有改线上成绩口径或公布方式。
- **档位只升不降**：任何人（门禁自己除外）加过的 `tier-1`/`tier-2`/`tier-3` 或 `needs-owner` 都把 PR 至少抬到那一档，事后摘掉也不降；低于判定档位的档位标签不算，门禁换成判定的那一档并在结果里写明。
- **每份改动都要有第二个人读过**：除了只改说明文字（`README.md`、`docs/`、`agent_docs/` 里不属于规则的 `.md`）和测试的 PR，第一、二档都要等一个没写它的 Agent 审完这一版，在评论里写「独立审查：…」那一行，门禁才放行；没有就停在等待，去找人审，不用问负责人。审完没有要负责人定的，照上面的格式写「不属于第三档」；放宽权限或可见范围、新增花钱这类要他定的（包括上面说「不写这行」的），把这几个字换成「要负责人同意」，门禁就按第二档等他：早先记过的同意不算，把这一点问过他以后，摘掉 `owner-approved` 再加一次。第二档正文的「合并许可」行要带他同意的日期（如 `2026-12-22`）。
- **谁判定**：`.github/workflows/merge-gate.yml` 用 main 上的 `.github/scripts/merge_gate.py` 读 PR 改动和 Codex 摘要，在 PR 最新一版写 `merge-gate` 状态，并打 `tier-1`、`tier-2` 或 `tier-3` 标签。机器只做保守的路径和逐行检查，宁可判高一档；看不出来的（产品方向、普通文件里藏着的行为变化）由 Codex 按下方审查规则把关。Codex 审到的内容和最新一版只差追平 main 时不用重审。
- **Agent 怎么做**：开非草稿 PR，Codex 会自动审；有问题就修，再发 `@codex review`，直到没有未解决的问题，最多 3 轮（见下一条）。`merge-gate` 成功、会上线的改动也在试用站走过以后，才打开自动合并（`gh pr merge --auto --squash`，或 REST `pulls/{n}/ccr/auto_merge`）；这时检查已全部通过的，直接合并。`merge-gate` 不成功时门禁会关掉自动合并，状态说明写着还差什么。分支落后 main 时先更新分支。Codex 关于档位的意见不能自己标为已解决，改成第二档等负责人。
- **审查最多 3 轮**：
  - 同一版几个人审都算一轮。开 PR 前最多 2 轮；Codex 第一次看已是第 3 轮的，再加一轮复核。只追平 main、解冲突或修检查失败，只补审那一处，不算。
  - 每个审查者第一次看全部改动，之后只看新改的部分和上一轮的问题；写「独立审查」那一行的人必须看过全部改动。修的人把同一类问题一次找全改完，不要一轮补一处。
  - 问题算不算解决由审查者定，写代码的不能自己标；有没解决的问题不合并。
  - 第 3 轮还有没解决的，不接着一处处补：先写清为什么反复出问题，再把出问题的那块拿出去另开 PR（原 PR 只复核拿掉得干不干净），或整个换做法。新 PR 写明接的是哪个 PR、还有哪些问题，原来的 `tier-3`、`needs-owner`、`teacher-feedback` 带过去。只能这样换一次，再过不了就报告负责人。
- **撤回同意和改门禁自身**：负责人撤回同意时，去掉 `owner-approved`（第三档删掉正文的「合并许可」行或摘掉 `tier-3-owner-ok`）、关掉这个 PR 的自动合并，并发 `repository_dispatch merge-gate {pr}` 重判。改了门禁自身（`.github/workflows/merge-gate*.yml`、`.github/scripts/merge_gate.py`）的 PR 不开自动合并，门禁每次判定都会关掉它（它们属于第三档）；负责人同意并按「十一」记下后，Agent 先发 `repository_dispatch` 重判，看到 `merge-gate` 成功再带 sha 手动合并。转发器在 PR 自己的版本里运行，这样标签变化即使没被转发也不会放行。
- **谁合并谁管到底**（负责人 2026-12-22 定）：会上线的，合并前在试用站把改到的流程真的走一遍；上线后确认正式站跑的就是这一版、过了观察期、改到的功能真的好了。正式站只看：不造数据，不动学生的作业和成绩。看不到的照实写靠什么判断。核对结果写在那个 PR 的评论里；自己合的上一份没核对完，不合下一份（撤回除外）。
- **出错退回**：正式站上线时体检或观察期失败会自动退回上一版。之后合并这个 PR 的 Agent 立刻开 `Revert "…"` PR 把改动从 main 撤掉；上线后才发现的问题也一样。撤回不用先问他：只原样撤那一份、不夹别的，检查照跑，审过再合；正文写「合并许可：负责人 2026-12-22 定，撤回由 Agent 负责，撤的是 #<号>」并加 `owner-approved`，撤完告诉他。原样恢复上一版成绩口径或公布方式的，审查者不加 `tier-3`。只限自己合的、还没核对完的那一份，或正式站正因它出错的；更早的按「十」当新改动。带数据库迁移的、撤了会改合并或上线规则的（`.github/`、本文件、`CLAUDE.md`、部署脚本）、撤了会放开权限、数据可见范围或让未公布成绩露出来的，先问。试行期间每次自动退回、被放行检查拦下和事后撤回都记进每晚汇总。

## Code Review Rules

- 检查资源归属和数据可见性。角色正确仍须验证课程、班级、任务及提交归属；未经授权的用户不得从接口、导出、缓存或错误响应拿到受限数据。
- 检查成绩与学习记录的一致性。未公布的成绩和评语不得提前暴露；修改提交、重试、对话、作答卡、评分输入或统计口径时，检查是否会改变已有学生的成绩或重复计分。成绩指标只能来自 `lib/metrics/scores.ts`。
- 检查默认行为和外部副作用。新功能默认对所有人开放、已发布任务的行为变化、额外的模型调用、对外发送或不可逆的数据操作，需要写明范围，并对照「十」看是否需要负责人同意。
- 碰评分、权限的修补类 PR（见「十二」）：判断它是不是修补、收紧或统计汇总，是否改合并规则、线上成绩口径或公布方式。不属于第三档时，在审查结论里按「十二」的格式写一行「独立审查：Codex，版本 <sha>，不属于第三档，理由：…」；属于的作为 P1 报告并说明应加 `tier-3`。
- 检查档位（见「十二」）。标为 fix、refactor、perf、style、ui、feat、test、docs 的 PR，如果实际改变评分、权限或数据可见范围、删改已有数据、账号安全、主流程或默认开放范围、增加模型调用，或者在做新的产品方向而不是修复和打磨，作为 P1 报告；fix 带的测试要能在修复前失败；feat 要默认关闭。
- 正文有「需求：」的 PR，对照那句看：多做的，或碰到「十」的清单而需求没说到的（删改数据、放宽权限、明显花钱、对外发送、默认开放），以及测试变少或被跳过、改了依赖而需求没说到的，作为 P1 报告；拿得到他原话的审查者先核对那句和原话一致。需求说到的，不再要求他同意，也不按上一条报档位问题。
- 第一轮把看到的问题一次报全，同一类合成一条。之后几轮只看上一版以来新改的部分，和上一轮的问题修好没有；早先漏看的，凡是影响成绩、权限、数据、主流程、账号安全、隐私和密钥、花钱、门禁、上线和回退、默认开放范围的，哪一轮都要报；小问题不再补报。
- 不重复 CI 已经做的事（类型、lint、格式、测试命令）；只报告会造成上述后果的问题。

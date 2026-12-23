# Deployment Details

## Git Remote

- GitHub: `AlexAnys/finsim_Mini`（公开仓库）
- Remote: `origin` → `https://github.com/AlexAnys/finsim_Mini.git`
- main 受 branch protection 保护：必须 PR + `quality` + `staging-deploy` 两个 status check 全绿才能 merge；不关闭或绕过保护。

## CI/CD Pipeline（GitHub Actions）

十个 workflow，位于 `.github/workflows/`：

| Workflow | 触发条件 | 作用 |
|----------|---------|------|
| `ci.yml` | PR opened/synchronize/reopened 或手动dispatch | 先分类；纯文档轻量检查，其余类型检查 + lint + 测试；核心改动打标签 |
| `deploy-staging.yml` | PR 开/同步/重开/转 ready_for_review | 纯文档报告轻量检查成功；其余部署 staging、迁移、健康检查与 Playwright smoke |
| `deploy.yml` | push 到 main（PR merge 触发） | 纯文档只检查文档；只改测试/CI/Agent 工具也不部署；其余 tarball→scp→build→docker compose up→prod SHA + schema-ready smoke |
| `cleanup-staging.yml` | PR closed | 纯文档不连接服务器；其余仅在 staging 属于这个 PR 时 down |
| `usage-report.yml` | 合并到 main；每日定时（12-16 起有触发，常晚 5 小时以上） | 在服务器上生成功能使用汇总，加密后才输出 |
| `production-watch.yml` | 每 10 分钟定时（实际常晚数小时）、手动 | 正式站先救再报；核心功能连续失败时开或更新问题单，见 `agent_docs/feature-watch.md` |
| `server-diagnose.yml` | 手动 | 只读诊断：明文只有状态字段，日志和响应头加密后输出 |
| `feedback-inbox.yml` | repository_dispatch `feedback-inbox` | 只取获准老师的网页反馈，在服务器上加密后才输出 |
| `merge-gate.yml` | Codex 摘要更新、repository_dispatch `merge-gate`（PR 变化经 `merge-gate-relay.yml` 转来）、fork PR 的转发器跑完（workflow_run） | 第一档自动合并试行：判定档位和 Codex 是否审到最终内容，写 `merge-gate` 状态，见 AGENTS.md「十二」 |
| `merge-gate-relay.yml` | PR 推送、改标题、加减标签、转可审、开自动合并 | 本仓库分支的 PR 发 repository_dispatch 请 main 上的 merge-gate 重判；fork 的 PR 什么都不做，由 merge-gate 经 workflow_run 接手；不运行 PR 代码 |

仓库、Actions 日志和 artifact 都是公开的。会打出日志、展开后的配置或查询结果的命令，只能放在 `# >>> encrypted` / `# <<< encrypted` 之间，并紧接着用 `openssl cms -encrypt` 加密；staging 失败的截图、视频和 trace 用 `.github/certs/ops-evidence.crt` 加密后才上传。`.github/scripts/tests/test_public_outputs.py` 检查这些规则。解密私钥不在仓库里。

分类范围与本地命令见 [按变更范围验证](validation-routing.md)。只有完整路径占用共享 staging 锁；文档失败会明确报告失败，不把整个必需检查留在等待状态。

完整路径的部署架构（不走 ghcr.io）：合并提交与 PR head 的 tree 相同、且 PR 最后一版上两项必需检查各自最近一次 GitHub Actions 结果都是成功时才部署（`.github/scripts/release_gate.py reuse`）→ `git archive` 成 tarball → scp 到阿里云 → 服务器本地 `docker compose build + up`。规避国际带宽问题。镜像不含 commit SHA（`APP_GIT_SHA` 由 compose 在运行时注入），所以与 staging 内容相同的生产构建直接命中服务器上的构建缓存。

缺这份证据时（管理员合并、分支落后、直接推送、试用站被跳过或后来失败），正式站保持上一版，`held` job 失败并写明原因。补救有两条：下一个经过试用站的 PR 合并时会把这次改动一起上线；或由负责人在 Actions → Deploy → Run workflow 勾选 `confirm_unverified`，先跑与 `ci.yml#quality` 相同的检查（含 pilot，`test_deploy_workflow.py` 保证两边一致）再上线当前 main。Agent 不得在没有负责人明确同意时发起这个手动上线。部署前还会读正式站当前版本，正式站已是更新的提交时放弃这次切换，旧运行被重跑也不会盖掉新版。

合并了却没启动上线的，会自动补上：自己不上线的推送（只改测试、文档），和每天几次的定时运行，都会拿正式站在跑的版本和 main 比（`release_gate.py catch-up`）。最近一份会上线的改动，合并满 15 分钟还没启动过上线、又有 PR 上的证据，就把当前 main 部署上去；更早的改动跟着一起上，被退回又还没撤掉的也一样，和平常合并相同，所以退回后要尽快撤掉。最近这一份启动过上线的不重来（可能已自动退回，或有人取消了），缺证据的不上：这两种开一张 `deploy-behind` 问题单写明原因，跟上以后自动关。正式站打不开、GitHub 没答全、这份正在上线时不判断，下次再看。来历：2026-12-24 #118 合并时 GitHub 报 502，没启动上线；接着只改测试的 #140 也没把它带上去，没人收到提醒。

## 干净版本发布与运行身份

完整路径由 `scripts/ops/deploy-release.sh` 统一执行：tarball 解到全新的 `releases/<完整SHA>/`，构建 `finsim-app:<SHA>`（staging为 `finsim-staging-app:<SHA>`），等待 PostgreSQL ready → 生产先等一个空闲时刻（最近 10 分钟没有 AI 调用、答题或提交，最多等 90 分钟，查不到就不等；切换会让站点中断约 10 秒并打断进行中的 AI 回复）→ 私有备份 → migrate → 新镜像先在旁路端口（生产 3002、staging 3003）启动，`live-check.py candidate` 确认就绪、SHA、`/login` 及其静态资源，不通过就不切换 → 切换 current/根 compose → 启动 → 校验 `/api/health/ready` 中实际 SHA 与必要数据库列/表 → 观察期（生产 5 分钟、staging 1 分钟，每 10 秒一次）连续 3 次失败自动退回上一版本 → 安装定时任务 → 写 last-deployed。同一台机器上同一时间只构建一个镜像（`/run/lock/finsim-build.lock`）；构建最多 40 分钟，超时即取消、本次部署失败（staging 会重新拉起构建前停掉的应用），不再长时间占着锁。不会覆盖解包旧源码，不 reseed、不删卷、不自动回滚数据库迁移。

因为退回只恢复代码，迁移必须让上一版仍能运行：只加表、加可空或带默认值的列、加索引。删除/改名/改类型/改必填/批量改写数据的迁移，以及对已上线迁移的任何修改，会被 `.github/scripts/migration_guard.py` 在 quality、staging 和生产的变更分类里拦下，直到产品负责人同意并把迁移目录名写进 `.github/migration-approvals.txt`。

根 `.env` 保留原位置。Compose 顶层 name 固定；根 compose 指向 current 中同名文件，`.env` 的 FINSIM_BUILD_CONTEXT 指向 current，兼容既有 health-guard 的 `/opt/finsim/docker-compose.yml` 入口。运维命令仍应显式传 `--project-directory /opt/finsim --env-file /opt/finsim/.env -f /opt/finsim/docker-compose.yml -p finsim`，staging替换对应目录/项目名。

应用返回 `/api/version`（app、gitSha、environment、非密钥模型路由配置的configHash）和 `/api/health/ready`（数据库及必要schema契约可读才200）。本地未冻结代码标记development；正式QA使用实际候选commit的APP_GIT_SHA。Playwright CI在整套测试前后检查PLAYWRIGHT_EXPECTED_SHA。共享URL的人工作测也要先后看version，不能把旧PR评论当永久版本地址。

运行依赖全部来自package-lock，Prisma CLI来自同一个production依赖树，不再在runner中无锁npm install。Next固定16.4.6、React/ReactDOM19.2.8；Next关闭agentRules自动改写AGENTS，也关闭agentUpgrade（有新安全通告时它会打断agent的一次构建；通告由每周健康检查跑`npm audit`来看）。安全依据：2026-12-22 `npm audit`对16.3.4报严重漏洞，对16.4.6不再报。Node镜像/CI使用22 LTS。

## 业务调度、备份与恢复边界

- 两个环境部署都要求CRON_TOKEN。GitHub Secrets注入CRON_TOKEN及已配置的provider密钥；GitHub Variables可显式配置AI_PROVIDER/AI_FALLBACK_PROVIDER及各AI_*_PROVIDER/MODEL。空值保留服务器现值，部署不再强改mimo或擅自切deepseek。Compose显式传入全部已声明feature配置。
- Host `/etc/cron.d/finsim-production` 每2分钟运行公布扫描、job/AI-run补偿；每周一03:30生成周报。staging只跑补偿，不自动消耗周报模型。时点采用服务器本地时区。Python ops兼容当前服务器3.6，依赖现有cron、flock、Docker Compose；没有新增云防火墙规则。
- PR 关闭时，只有归属匹配的 staging 才移除自己的 cron/logrotate，等待在途补偿退出后停栈；停栈失败保留归属记录并报错。生产调度不受影响。
- 每次迁移前及每天03:15，`backup.sh`保存DB custom dump、uploads压缩包、runtime.env、SHA256校验到`ROOT/backups/<UTC时间>/`；目录700/文件600，不在public/uploads或Web目录。先验证pg_restore目录和gzip结构再标成功。DB和文件分步快照不等价于跨存储事务快照，需实际恢复演练。
- `ROOT/deployment-history/<时间>/`留前一env/compose与本次backup路径。部署失败恢复旧应用配置，保留已做的迁移和所有数据；不执行破坏性数据库回滚。新schema变更应保持旧版本至少可读，不能用应用回滚代替schema恢复计划。
- 不自动删除备份/旧release；达到容量阈值时应转移和核验后再明确清理。**服务器本地备份不等于异地灾备**：把已校验备份另存到独立受限存储；凭据、目标和保留时长由部署负责人配置。本流程不会擅自上传学生资料。
- 正式投用前，在隔离PostgreSQL库恢复database.dump（pg_restore --exit-on-error），解压uploads到隔离目录，校验记录数/附件读回/代表性成绩。只检查dump目录不能声称恢复成功。生产或共享staging重置需要单独明确意图。

检查最近调度可读ROOT/last-cron-frequent.json及last-cron-weekly.json；失败细节写私有cron.log/backup.log，按周轮转，不输出token或学生答案。生产/主机故障通知不由这些脚本自动发送，仍使用现有运维通知渠道。

生产发布会备份并更新现有宿主 health-guard：探测 `/api/health/ready`，保留连续失败阈值、冷却和磁盘观察；恢复命令显式绑定 production 的目录、env 和 compose project，并以 `--no-recreate` 拉起缺失服务。不会把数据库故障时仍可用的登录页当作健康，也不会主动重建正在运行的容器。自定义未知探测 URL 会报错，保留原脚本。

**每晚清掉没人用的 Docker 残留（2026-12-21 起）**：编译被打断、引擎崩溃、镜像删了而编译缓存还指着它时，会在镜像库里留下没有任何镜像或容器在用的层；Docker 自己的 image/builder prune 只顺着镜像和缓存记录删，碰不到它们（12-21 累计 400 层 38G，12-19 磁盘满的根源之一）。`scripts/ops/docker-leftovers.sh report` 只列出，`clean` 才删：拿值守、编译、镜像三把锁（有编译、上线或值守在跑就跳过）→ 停引擎（live-restore 下容器不停，12-21 实测 4 秒、10 个容器都没重启）→ 把没人用的层**挪开** → 起引擎 → 核对镜像列表、在跑的容器、每个镜像的目录和正式站都和之前一样 → 才真正删除；任何一项不对就全部挪回。镜像或容器在用的层、容器挂载、编译缓存提到的、2 小时内新建的、正在挂载的一律不动；脚本无论怎么结束都会把引擎重新启动。每晚 4 点的清理（`RESTART_ENGINE_WHEN_BIG=1`）在清完编译缓存后调用它：最近 10 分钟没人用网站、残留超过 `LEFTOVER_MIN_MB`（默认 2048MB）才清，否则只在 `cleanup.log` 记下数量。

**正式站自动值守（先救再报，负责人 2026-12-20 定）**：服务器自己的 cron（`/etc/cron.d/finsim-production`，正式站更新时由 install-schedule.sh 写入）每 5 分钟跑 `scripts/ops/rescue-cron.sh` → `rescue.sh`，做了恢复或需要人处理时记进 `/opt/finsim/rescue-events.log`；`.github/workflows/production-watch.yml` 每 10 分钟（GitHub 定时尽力而为，2026-12-20 新加的定时几小时没触发）经 ssh 也跑一次 `rescue.sh`，并用 `rescue-report.sh` 取回服务器记下的新情况一起上报。两处同时跑时由 `/run/lock/finsim-rescue.lock` 只放一个。正式站不可用、磁盘空余少于 3G 或 Docker 引擎超过 2400MB 时，不等人，只做已验证安全的几步：正式站不可用或磁盘快满时停试用站编译；live-restore 开着时重启臃肿的引擎（容器不停）；空余少于 8G 时清 1 小时前的编译缓存；`--no-recreate` 拉起缺失服务，仍不行再重启 `finsim-app`。正常时还在服务器本机经入口（Caddy+证书，`--resolve` 到 127.0.0.1）打开一次，打不开只报「需要人处理」、不动入口程序（它同时服务 lab）。做了什么、是否恢复，由 `.github/scripts/production_watch_notify.py` 写进带 `prod-rescue` 标签的 issue 并 @负责人；同一「需要人处理」状态一小时最多提醒一次。正式站在更新时不动；更新期间网站连续 15 分钟打不开（切换本身只断十来秒）报「需要人处理」，仍不动手。每条 docker、systemctl 命令都有时限（启动、重启 120 秒），卡住就放弃这一步并写明；`rescue-cron.sh` 另给整轮 55 分钟的总时限，超时连同它启动的命令一起停掉、按「需要人处理」记下，锁随之释放。停正式站、删数据、改账号、花钱仍先问负责人。

## 生产服务器（finsim.anlanai.cn）

- IP：**`8.153.77.17`**（公司账号阿里云 ECS，cn-shanghai，2 核 4G）
- OS：Alibaba Cloud Linux 8
- SSH：`ssh -i ~/.ssh/finsim_gha root@finsim.anlanai.cn`（公钥指纹 `SHA256:Z18m8t+DJraKpOrlY5HavAFI8JHXvzRqmv8usNCuI8A`）
- 入口：`https://finsim.anlanai.cn` (caddy 反代 → `127.0.0.1:3000`)

旧 IP `47.100.98.69` 是个人账号 1 核 2G，已闲置，不再使用。

### Caddy 反代

容器 `finsim-caddy`（caddy:2-alpine），**host network 模式**，配置文件 `/opt/finsim-caddy/Caddyfile`：

```
finsim.anlanai.cn          → 127.0.0.1:3000   生产
staging.finsim.anlanai.cn  → 127.0.0.1:3001   staging（本流程改造引入）
anlanai.cn                 → 静态 file_server
www.anlanai.cn             → redir anlanai.cn
```

Reload 命令：`docker exec finsim-caddy caddy reload --config /etc/caddy/Caddyfile`

### 生产 stack

- 部署目录：`/opt/finsim/`
- `.env`：`/opt/finsim/.env`，不进 git，由 `scripts/ops/sync-env.py` 创建私有候选文件，部署成功切换时原子更新；未提供的设置保留
- Compose project：默认 `finsim`
- 容器：`finsim-app:3000` + `finsim-postgres:5432`
- Volumes：`pgdata` + `uploads`
- PostgreSQL 宿主端口仅绑定 `127.0.0.1:5432`（staging 为 `127.0.0.1:5433`）；容器内继续使用服务名连接，远程维护使用 SSH 隧道或 `docker exec`。

## Staging stack（本轮新增）

- 部署目录：`/opt/finsim-staging/`
- `.env`：`/opt/finsim-staging/.env`（一次性 `cp /opt/finsim/.env` + 改 `NEXTAUTH_URL=https://staging.finsim.anlanai.cn`，**不进 git**）
- Compose project：`finsim-staging`（命令：`docker compose -f docker-compose.staging.yml -p finsim-staging`）
- 容器：`finsim-staging-app:3001` + `finsim-staging-postgres:5433`
- Volumes：`staging-pgdata` + `staging-uploads`（独立于生产）
- DNS：`staging.finsim.anlanai.cn` A → `8.153.77.17` TTL 600（阿里云 alidns）
- 数据：首次从生产 `pg_dump | psql` 灌入，之后 PR 部署只跑 `prisma migrate deploy`（增量），不 reseed。共享单一栈，不同 PR 之间通过 `concurrency: staging-shared` 串行排队。

### Staging 重置（数据偏离生产太远时）

```bash
ssh -i ~/.ssh/finsim_gha root@finsim.anlanai.cn
docker exec finsim-postgres pg_dump -U finsim -d finsim --clean --if-exists --no-owner --no-acl > /tmp/dump.sql
docker stop finsim-staging-app
docker exec finsim-staging-postgres psql -U finsim -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='finsim' AND pid <> pg_backend_pid();"
docker exec -i finsim-staging-postgres psql -U finsim -d finsim < /tmp/dump.sql
docker start finsim-staging-app
rm /tmp/dump.sql
```

## 日常开发部署流程

先分类。纯说明文档只运行轻量检查，并确认新增媒体的实际展示；两个必需检查成功后正常合并，不部署 staging 或生产。只改测试、CI、Agent 工具（`deploy.yml` 除外）的 PR 照常完整验证，合并后不部署生产，见 [按变更范围验证](validation-routing.md)。以下为完整验证路径：

```
feat 分支开发 → push → 先审先测 → 开 PR
    ↓
GitHub Actions 并行跑：
  - ci.yml#quality        类型/lint/test
  - ci.yml#core-change-label  打 core-change 标签（如改 auth/grading/schema/deploy infra）
  - deploy-staging.yml#staging-deploy  部到 staging.finsim.anlanai.cn
    ↓
PR 评论自动出现 staging URL
    ↓
人工在 staging 实测 → 确认无问题
    ↓
点 Squash and merge（branch protection 强制 squash + 合并后删分支）
    ↓
deploy.yml 触发 → tarball → scp → docker compose up → 生产 SHA + schema-ready smoke
    ↓
finsim.anlanai.cn 上线（约 4 分钟）
    ↓
cleanup-staging.yml 同时跑：仅当 staging 当前装的就是这个 PR 时才 down
```

## 关键命令

```bash
# 开新 feat 分支
git fetch origin && git checkout -b <agent>-<topic> origin/main

# 推送（已有 PR 的 synchronize 触发 CI；不开重复 push CI）
git push -u origin <branch>

# 开 PR（先分类，完整路径才起 staging）
gh pr create --base main --fill

# 看 PR 状态
gh pr checks

# 看自己的 staging URL（PR 评论也会自动贴）
echo https://staging.finsim.anlanai.cn

# 回滚生产：在 GitHub UI revert 那个 PR → 自动产生新 PR → merge 后部署回滚
gh pr view <revert-pr-number>
```

## GitHub Secrets（已配置）

- `SERVER_HOST` — `finsim.anlanai.cn`
- `SERVER_USER` — `root`
- `SERVER_SSH_KEY` — SSH 私钥（finsim_gha）
- `MIMO_API_KEY` / `MIMO_BASE_URL` — AI provider key（生产 + staging 共用）
- `GITHUB_TOKEN` — workflow 自动注入，用于 gh pr comment / gh pr edit / gh label create

## 紧急 hotfix 流程

如果 staging 暂时不可用，仍保留 PR 和两个必需检查，不关闭保护或伪造成功。纯文档走正常轻量路径，不受 staging 服务影响；应用变更先定位并修复实际阻塞，再按对应范围验证。紧急发布需要人工决定时，说明具体失败、影响与已验证范围。

## Branch protection 配置

```json
{
  "required_status_checks": {
    "strict": true,
    "contexts": ["quality", "staging-deploy"]
  },
  "enforce_admins": false,
  "required_pull_request_reviews": {
    "required_approving_review_count": 0,
    "dismiss_stale_reviews": true
  },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false
}
```

### 本地旧上传目录

未显式配置FILE_STORAGE_PATH时默认使用私有`./data/uploads`。以前未显式配置的本地环境若需旧文件，请暂设`FILE_STORAGE_PATH=./public/uploads`，或显式把文件迁移到私有目录；本次不会移动或删除旧文件。生产/staging Compose一直显式挂载`/data/uploads`，不受这个默认值调整影响。

CI不再同时监听push与pull_request，避免同一候选重复跑完整E2E；strict protection仍要求追平最新base，update-branch生成新head并触发synchronize。手动workflow_dispatch明确走完整路径。标题/正文修改不触发重验。

## DeepSeek文本迁移（用户已授权，已完成）

文字交互与常规任务默认 `deepseek-flash`，复杂评价/主观批改/生成/洞察用 `deepseek-v4-pro`，单源为lib/ai/text-model-policy.json。本次迁移MiMo/空文本默认，不改语音/OCR端点或媒体密钥，其他明确自定义provider/model保留。DEEPSEEK_MODEL默认留空，避免遮盖feature策略。

迁移已于 2026-09 完成。2026-12-05 起部署不再真调 DeepSeek 做前置探测，也不再迁移 DB 设置：探测曾因接口抖动挡住部署，而每次重跑迁移会把 AI 设置里手动选的 MiMo 改回 DeepSeek。`scripts/ops/probe-deepseek.py`（对官方 Flash/Pro 各做一次真实 generation）与 `scripts/ops/migrate-text-ai-settings.mjs`（迁移前备份映射、事务内写 receipt）保留，需要时手动运行。

旧请求名 `deepseek-v4-flash` [2026-09-10 起停用](https://api-docs.deepseek.com/updates)，官方暂时把它转到 V4.1 Flash，也就是 `deepseek-flash` 现在用的模型，没说转到哪天。新旧名对照写在 text-model-policy.json 的 `renamedModels`：应用把老师存过的、环境变量里的旧名都按新名请求，部署时 `sync-env.py` 把服务器 `.env` 里的旧名也换掉；只换名字，不会把 Flash 换成 Pro。以后再有模型改名，在 `renamedModels` 加一行，并把策略里的旧名换掉。探测脚本只接受 `deepseek-flash` 和 `deepseek-v4-pro` 各自返回原名，跨模型、未知后缀仍拒绝。

CI使用同DeepSeek调用路径、loopback协议fixture，正式业务的真实模型验证单独记录。协议E2E不能替代官方模型/密钥成功及教学效果评估。

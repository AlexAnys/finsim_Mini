# 本地预览槽位（scripts/dev/slot.py）

两个分支要同时预览、同时跑检查时，用本地预览槽位。每个槽位独占一套资源，互不污染；共享 staging 仍保留给需要服务器环境的验收。

## 为什么需要

git worktree 只隔离代码。端口、数据库和迁移、上传文件、登录 cookie、密钥、AI 调用这几项，如果不分开，A 的动作就会改变 B 看到的结果。槽位把它们一起分开：

| 资源 | 槽位 1 | 槽位 2 |
| --- | --- | --- |
| 预览网址 | `http://slot1.localhost:3110` | `http://slot2.localhost:3120` |
| Postgres 容器 | `finsim-slot1-db`，`127.0.0.1:55410`，库 `finsim_slot1` | `finsim-slot2-db`，`127.0.0.1:55420`，库 `finsim_slot2` |
| 假 AI | `127.0.0.1:3190` | `127.0.0.1:3200` |
| 上传、日志、密钥 | `~/.finsim-slots/slot-1/` | `~/.finsim-slots/slot-2/` |

规则：槽位 N 的应用端口 = 3100+10N，数据库 = 55400+10N，假 AI = 3180+10N。

## 五个入口

在 worktree 根目录运行。每个命令输出一段 JSON；退出码 0 成功、1 失败、2 拒绝（拒绝时什么都没改）。

```bash
python3 scripts/dev/slot.py status                      # 两个槽位被谁占用、是否健康
python3 scripts/dev/slot.py start 1                     # 用当前 worktree 的 HEAD 起槽位 1（默认假 AI）
python3 scripts/dev/slot.py check 1                     # 核对身份（SHA、数据库），再跑 pilot 浏览器测试
python3 scripts/dev/slot.py check 1 --suite identity    # 只核对身份
python3 scripts/dev/slot.py check 1 --grep "XLSX"        # 只重跑标题匹配的测试（失败后用）
python3 scripts/dev/slot.py preview 1 --page /teacher/dashboard --shot --login teacher   # 网址、账号，可截图
python3 scripts/dev/slot.py logs 1 --source app --grep error   # app / ai / db / setup / check，密钥已遮蔽
python3 scripts/dev/slot.py clean 1                     # 停进程、删容器和上传目录、释放租约
```

- `start` 可以重复调用：同一 worktree、同一提交、槽位健康时直接返回现状；加 `--fresh` 强制重建。
- 槽位被别的 worktree 占着、端口被不认识的进程占着时，`start` 拒绝并说明是谁。
- `clean` 只释放本 worktree 持有的租约；确需代他人清理时加 `--force`。
- worktree 有未提交改动时可以预览，但 `wip: true`，应用报告的 `gitSha` 是 `development`，结果不能当正式验收。
- 第一次在新 worktree 启动会自动 `npm ci`，比较慢；之后几秒到一分钟。第一次跑 `check` 前需要 `npx playwright install chromium`。
- `check` 失败时结果里有 `failed`（失败的测试标题）和 `next`；`status` 发现槽位不健康时也给 `next`。槽位用 `next dev`，页面第一次访问要现编译，比 CI 的生产构建慢，偶尔会暴露页面数据没加载完就能点按钮这类竞态，先用 `--grep` 单独重跑确认。
- 种子账号：`admin@finsim.edu.cn`、`teacher1@finsim.edu.cn`、`student1@finsim.edu.cn`，密码 `password123`。数据库每次 `start` 都从迁移和合成种子重建，不含任何真实数据。

## AI：默认假 AI，可选真 DeepSeek

- 默认 `--ai mock`：每个槽位一个 `tests/e2e/pilot/mock-ai-server.mjs` 进程。确定、免费，`check` 的 pilot 测试只在这种模式下运行。
- 预览真实效果时用 `start 1 --ai deepseek`。key 只从 `~/.finsim-slots/deepseek.env` 读取，不读 worktree 的 `.env`：

  ```bash
  mkdir -p ~/.finsim-slots && grep '^DEEPSEEK_API_KEY=' ~/dev/Finsim-Mini/.env > ~/.finsim-slots/deepseek.env && chmod 600 ~/.finsim-slots/deepseek.env
  ```

  真 AI 模式会打开应用自带的限流：每个用户、每个功能每小时最多 30 次（`--ai-limit` 可调）。这是粗粒度护栏，不是费用预算；两个槽位共用同一个 key 的额度。

## 隔离是怎么保证的

- 应用进程不继承你 shell 里的变量（只保留 PATH、HOME、代理等），worktree 里 `.env*` 文件出现的每个键都先置空，再写入槽位自己的值，所以真实密钥和 `localhost:5432` 不会混进来。
- 浏览器按主机名存 cookie、不区分端口，所以人工预览请用 `slotN.localhost`，不要两个槽位都用 `localhost`：实测在同一个浏览器里用 `localhost:3110` 和 `localhost:3120` 先后登录，两个槽位都会掉线；换成 `slot1.localhost`、`slot2.localhost` 后各自保持登录。自动化测试和截图各用独立浏览器上下文，用 `127.0.0.1` 即可（脚本里的 Node、curl 不一定能解析 `slotN.localhost`，浏览器可以）。
- 每个槽位的 `AUTH_SECRET` 不同：槽位 1 的登录 cookie 拿到槽位 2 不被承认。
- 容器带 `finsim.slot=<N>` 标签，`clean` 只删这些容器；进程只按记录的进程组停止，并先核对命令行，防止进程号被复用后误杀。
- 租约在 `~/.finsim-slots/slot-N/lease.json`，每次命令的耗时追加到 `~/.finsim-slots/timings.jsonl`，用来判断是否需要更多槽位。

## 已知限制

- 同一个 worktree 同时只能占一个槽位；也不要在同一 worktree 里另开 `npm run dev`。
- 槽位里没有定时任务；需要时用槽位的 `CRON_TOKEN` 显式调用 `/api/cron/*`。
- 槽位只在本机可见，给老师看的预览仍走 staging。

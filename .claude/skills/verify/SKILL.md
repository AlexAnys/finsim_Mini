---
name: verify
description: 改了 FinSim 的页面、接口或服务后，把应用跑起来，用真浏览器走一遍受影响的路径，并留下证据。改了批改、交卷、成绩公布、权限，或说「已修好」之前用它；只改说明文档不用。
---

# 自测：在跑起来的应用里走一遍

类型检查和单元测试通过，不等于页面能用。这里只用仓库已有的工具，不另搭环境。

## 1. 跑起来

有 Docker：

```bash
python3 scripts/dev/slot.py start 1                      # 当前提交 + 合成种子 + 假 AI
python3 scripts/dev/slot.py check 1 --grep "关键词"       # 只跑相关的浏览器测试
python3 scripts/dev/slot.py preview 1 --page /teacher/dashboard --shot --login teacher
python3 scripts/dev/slot.py logs 1 --source app --grep error
python3 scripts/dev/slot.py clean 1                      # 用完收掉
```

没有 Docker（比如云端容器）：装一个 Postgres 16，听 `127.0.0.1:55439`、建库 `finsim_pilot`，再照 `scripts/ops/pilot-ci.sh` 里建容器之后的步骤逐条执行。连不起来就写明原因，把要走的流程写成浏览器测试放进 PR（`tests/e2e/pilot/`），由 CI 的 `quality` 走，走通前不合并，也不要写成通过。

## 2. 挑路径

| 改了什么 | 至少走这些 |
| --- | --- |
| 批改、评分、复核 | `manual-grading`、`review-release`、`teacher-progress-groups`、`core-flows` |
| 公布、学生看成绩 | `review-release`、`grades-feedback-drawer`、`metric-reconciliation` |
| 交卷、对话、作答卡 | `sim-submit-review`、`simulation-receipts`、`card-limits`、`teaching-mode` |
| 权限、班级、分组 | `group-visibility`、`teacher-roster`、`page-sweep` |
| 任何页面 | `ui-sweep`（电脑和手机宽度都开一遍） |

测试在 `tests/e2e/pilot/`，说明见 `tests/e2e/pilot/README.md`。没有覆盖到的路径，先加一条会失败的测试。

走完再专门找一遍边界情况，挑和这次改动沾边的（2026-12 的复查里，自动检查没拦住的错多半在这些地方）：

- 数量：空的、刚清空的、0 分、正好到上限、超出一个。
- 打断：刷新、返回、误按 Esc、连点两次、断网、失败后重试。
- 时间：交过的再打开，过了限时或截止才打开；老师发布以后再改任务。
- 身份：换别班的学生、协作老师（种子里没有，自己加一个）打开；再看接口返回的数据，有没有页面不显示、却不该给他的。

## 3. 批改的每个状态

种子库里现成有 12 份合成提交（`prisma/seed-grading-states.ts`），用 `teacher2@finsim.edu.cn` 打开课程「批改状态样例」里的三个任务，或用 `student1@finsim.edu.cn`（张三）看「我的成绩」。密码都是 `password123`。样例不放在 `teacher1` 名下，因为对账测试要用他的仪表盘数字。

| 任务 | 张三 | 李四 | 王五 | 赵六 |
| --- | --- | --- | --- | --- |
| 主观题 | 已公布 | 批改失败 | 批改中 | 已提交，等批改 |
| 模拟对话 | 公布后又撤回 | 需复核，先不出分 | 已出分，未公布 | 已公布 |
| 测验 | 已公布，有错题 | 迟交已扣 20%，未公布 | 批改失败 | 老师删掉的 |

改批改界面时，每个状态都打开一次，并核对两件事：学生在公布前看不到分数和评语；批改失败的学生看到的和「已提交」一样，任何地方都不出现「联系老师」。

## 4. 证据

- 修 bug：同一条测试在修复前失败、修复后通过，两个结果都写进 PR。
- 改界面：同一页面改前改后的截图。截图留本地，不入库。
- 写清跑的是哪个提交、哪些测试、哪些没跑。跳过、超时、连不上都不算通过。

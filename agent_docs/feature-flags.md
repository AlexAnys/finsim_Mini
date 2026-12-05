# 试做功能开关与使用记录

为老师需求做的新功能，先只对提出的老师打开，用熟、反馈好再开给所有人；不好用就收回。开放范围和紧急停用由管理员在「试做功能」页（`/admin/features`）修改，立即生效，不需要重新部署。

## 新增一个试做功能

1. 在 `lib/features/registry.ts` 的 `DEFINITIONS` 加一项：`key`（上线后不改名）、中文名、说明、「完整用一次」的定义、`actions` 及其中文名；浏览器可以直接上报的动作放进 `clientActions`。
2. 老师能看到的入口处判断是否打开：
   - 服务端：`await isFeatureEnabled(key, userId)`（`lib/services/feature-flag.service.ts`）
   - 前端：`const on = useFeature(key)`（`lib/hooks/use-feature.ts`，加载中为 `null`）
3. 已经发给学生的内容，用 `isFeaturePaused(key)` 决定紧急停用时是否收起；学生端是否显示由任务配置决定，不看老师的开关。
4. 关键步骤记录使用：服务端 `recordUsage({ feature, action, userId, role, targetType, targetId })`（`lib/services/usage.service.ts`）；前端 `reportUsage(feature, action, { targetId })`。未登记的动作会被丢弃。
5. 没打开时走的代码路径必须和改动前完全一致，并有测试锁住（例如批改提示词快照不变）。

## 判断规则

- 紧急停用优先：任何人都视为关闭。
- 开放范围：`off` 谁都没有；`users` 只给名单里的人；`all` 所有人。表里没有这一行等于 `off`。
- 读库失败时：「是否打开」按关闭处理；「是否紧急停用」按未停用处理，避免一次读库失败把学生正在用的内容收起。
- 结果在进程内缓存 15 秒；管理员修改后立即清掉本进程缓存。

## 回滚

| 档 | 做法 | 生效 |
| --- | --- | --- |
| 收回给某位老师 | 「试做功能」页移出名单，或范围改为关闭 | 立即 |
| 紧急停用 | 「试做功能」页点「紧急停用」 | 立即，所有人 |
| 撤回代码 | 撤回合并，走正常上线 | 一次上线时间 |

开关和名单的每次修改都写审计日志（`feature_flag.update / grant / revoke`）。使用记录在 `UsageEvent` 表，与合规用的 `AuditLog` 分开。

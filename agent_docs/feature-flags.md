# 试做功能开关与使用记录

为老师需求做的新功能，先关着，负责人本人开口后先只对提出的老师打开，用熟、反馈好再开给所有人；不好用就收回。开放范围和紧急停用由管理员在「试做功能」页（`/admin/features`）修改，1 分钟内生效，不需要重新部署。

目前在用的试做功能：学生作答卡，见 [student-card.md](student-card.md)；新教学模式（默认只给名单里的老师），见 [teaching-mode.md](teaching-mode.md)。

所有功能（含试做功能）都登记在功能目录里，使用记录和管理员「功能使用」页见 [feature-catalog.md](feature-catalog.md)。试做功能在目录里标为「试做」，key 与这里相同。

## 新增一个试做功能

先用 `node scripts/dev/new-feature.mjs <key> <中文名> --flag` 建好 `features/<key>/` 文件夹（见 [feature-template.md](feature-template.md)），再做下面几步。

1. 在 `lib/features/registry.ts` 的 `DEFINITIONS` 加一项：`key`（上线后不改名）、中文名、说明、「完整用一次」的定义、`actions` 及其中文名；浏览器可以直接上报的动作放进 `clientActions`。默认只给名单里的人；要默认所有人打开（管理员仍可关）就写 `defaultRollout: "all"`（试做功能这样写等于开给师生，要负责人本人开口）。
2. 老师能看到的入口处判断是否打开：
   - 服务端：`await isFeatureEnabled(key, userId)`（`lib/services/feature-flag.service.ts`）
   - 前端：`const on = useFeature(key)`（`lib/hooks/use-feature.ts`，加载中为 `null`）
3. 已经发给学生的内容，用 `isFeaturePaused(key)` 决定紧急停用时是否收起；学生端是否显示由任务配置决定，不看老师的开关。
4. 关键步骤记录使用：服务端 `recordUsage({ feature, action, userId, role, targetType, targetId })`（`lib/services/usage.service.ts`）；前端 `reportUsage(feature, action, { targetId })`。未登记的动作会被丢弃。浏览器上报另有三道检查（`lib/services/usage-client.service.ts`）：动作和角色要登记在 `clientActions`；老师、管理员上报时功能须对他打开，紧急停用时一律不收；每人每功能每分钟最多 60 条。能在服务端记的步骤尽量在服务端记。
5. 没打开时走的代码路径必须和改动前完全一致，并有测试锁住（例如批改提示词快照不变）。

## 判断规则

- 紧急停用优先：任何人都视为关闭。
- 开放范围：`off` 谁都没有；`users` 只给名单里的人；`all` 所有人。表里没有这一行（管理员没动过）时按登记里的 `defaultRollout`，没写就是 `off`。
- 读库失败时：「是否打开」按关闭处理；「是否紧急停用」按未停用处理，避免一次读库失败把学生正在用的内容收起。
- 结果在服务端进程内缓存 15 秒，管理员修改后立即清掉；前端缓存 1 分钟，所以对外说「1 分钟内生效」。
- 第一次给某功能加人时，开放范围自动设为「只给名单里的人」（默认所有人打开的功能保持所有人）；管理员之后设成「关闭」的，再加人不会重新打开。第一次只点「紧急停用」时开放范围保持默认。

## 回滚

| 档 | 做法 | 生效 |
| --- | --- | --- |
| 收回给某位老师 | 「试做功能」页移出名单，或范围改为关闭 | 1 分钟内 |
| 紧急停用 | 「试做功能」页点「紧急停用」 | 1 分钟内，所有人 |
| 撤回代码 | 撤回合并，走正常上线 | 一次上线时间 |

开关和名单的每次修改都写审计日志（`feature_flag.update / grant / revoke`）。使用记录在 `UsageEvent` 表，与合规用的 `AuditLog` 分开。

# 功能目录与使用记录

全站每个功能在 `lib/features/catalog.ts` 登记一次：名字、给谁用、核心/普通/试做、在哪个页面、怎样算「用起来了」、会调用哪些 AI 用途。使用记录、管理员的「功能使用」页和两周一次的功能评审都从这里读。

产品负责人 2026-12-07 定的记录范围：**只记谁在什么时候用了哪个功能，不记作答和对话内容，只有管理员能看**。

## 记录怎么来

| 来源 | 做法 | 动作 |
| --- | --- | --- |
| 打开页面 | `components/usage/usage-tracker.tsx` 挂在全站 Providers 里，登录后每换一个地址发一次 `{ path }`；服务端按目录的 `routes` 和角色认出功能，地址本身不存 | `open` |
| 页面里的标签、弹窗、面板 | 内容里放 `<FeatureOpen feature="key" />`，或在组件里 `useFeatureOpen(key)`（`lib/usage/track-client.ts`） | `open` |
| 浏览器里的按钮 | 按钮加 `data-usage="key:动作"`，动作要写进目录的 `actions` | 登记的动作 |
| 服务端成功后 | `recordUsage({ feature, action, userId, role })`：交卷（三类任务各自的 key，`submit`）、发布任务（`publish_task/publish`）、催交（`remind/send`）。这些动作同时写进目录的 `serverActions`，浏览器上报它们一律不收（否则能凭空造出「交过卷」） | 登记的动作 |

同一张 `UsageEvent` 表里还有两种不算「用过」的：`failed`（功能出错）和 `blocked`（被提示挡住），见 [feature-watch.md](feature-watch.md)。数使用人数和次数时要排除 `NOT_USAGE_ACTIONS`。

规则（`lib/services/usage-tracking.service.ts`）：用户和角色只取登录态；角色不在功能的 `roles` 里不记；同一人同一功能 30 分钟内只记一次打开、按钮动作 1 分钟一次；每人每分钟最多 60 次上报；试做功能对老师没打开或紧急停用时不记；写失败不影响页面。记录存 `UsageEvent` 表（feature、action、userId、role、时间），自动记录不写 targetId 和 metadata。

## 新增或改动功能

1. 在 `CATALOG` 加一项。新页面写 `routes`；页面里的功能写 `hostPages`，并在代码里放 `FeatureOpen` / `data-usage` / `recordUsage` 记录点。
   新接口还要在 `lib/features/api-owners.ts` 写明归哪个功能，坏了才说得出是谁坏了（`tests/api-owners.test.ts` 会检查）。
2. `tests/feature-catalog.test.ts` 会检查：每个 `app/**/page.tsx` 都有归属（只做跳转的页面和登录页除外）；代码里写的 key 和动作都登记过；只登记 `hostPages` 的功能确实有记录点；每个 AI 用途至少归到一个功能；同一地址对同一角色只归一个功能。
3. key 上线后不改名。真要改，旧记录会出现在「目录外的旧记录」里。
4. 试做功能（`lib/features/registry.ts`）在目录里标 `tier: "experiment"`、`flag: key`，两边 key 相同，见 [feature-flags.md](feature-flags.md)。

## 入口由目录生成（F2）

侧边栏、顶栏 AI 按钮、老师课程页标签、学生课程页标签的项、顺序和文字都来自目录里功能的 `entries`（`place`、`label`、`order`，课程标签另写 `tab`）。`lib/features/entries.ts` 的 `featureEntries(place, role)` 按角色排出来；页面只配图标（侧边栏 `NAV_ICONS`）和标签内容。

- 加入口：在功能上加一条 `entries`；侧边栏和顶栏指向功能的第一个 `routes`。课程标签还要在页面里加对应内容（`tests/feature-entries.test.ts` 会检查）。
- 下线入口：删掉那条 `entries`，功能和使用记录不受影响。
- 带试做开关（`flag`）的功能：入口经过 `components/features/feature-gate.tsx`，开关对这个人没打开就不显示（还没取到开关状态时也先不显示，免得闪一下）。
- `tests/feature-entries.test.ts` 锁住每个角色现在看到的入口，改目录时它会提醒。

## 怎么看使用数据

- 管理员登录后点侧边栏「功能使用」（`/admin/usage`）：按 7/14/30/90 天看每个功能的使用人数（分学生、老师、管理员）、打开次数、主要动作、反馈条数、最近一次，「谁用过」展开到人；下面是 AI 按用途的调用、失败、人数和估算费用。出过问题的功能会列在最上面的「要看一看的功能」，附修、改设计还是考虑去掉的建议和依据。
- 接口：`GET /api/admin/usage?days=14`（管理员，不含姓名）、`GET /api/admin/usage/<key>?days=14`（管理员，到人）。
- 服务器上（给功能评审的 Agent）：`python3 /opt/finsim/current/scripts/ops/usage-report.py /opt/finsim production 14` 打印 Markdown 汇总（只有人数和次数，没有姓名、邮箱、id；含每个功能的「回头用」人数、注册账号数、AI tokens 与是否记了费用、这段时间交的作业按类型的批改/公布/复核/平均得分率/失败后还没成绩、批改失败按原因和北京日期的次数；失败原因只在服务器上按审计日志 `ai_grading.failed` 归类，报错原文不出汇总；模拟对话 AI 批改调用次数、第一遍引用对不上而重批的次数、耗时和实际用的模型；批改失败交给老师的和失败后自动重批的分开数；模拟对话批完几次、几次交老师复核，引用的学生原话按「原样找到/只差标点空格/其实是客户的话/拼句/都找不到」的条数（审计日志 `ai_grading.complete` 的 evidenceCheck）；批改默认用的模型和温度、老师在 AI 工具设置里改过的组合与人数（不带老师是谁和补充要求原文）；这段时间有人交的任务按公布方式计数）；`--json` 打印原始数据。它用本机 CRON_TOKEN 调 `/api/cron/usage-report`。仓库公开，Actions 日志所有人可见：不要明文打印，评审取数由专门的 workflow 加密后再进日志：`.github/workflows/usage-report.yml` 每次合并到 main（以及每天 08:17 新加坡时间的定时，本仓库定时目前不触发）在服务器上生成 14 天和 30 天的汇总及 14 天原始数据，也可用 repository_dispatch `usage-report` 按需生成，用文件里的公开证书加密后输出，日志里只有密文；解密私钥不在仓库里，在评审方手中。改 usage-report.py 的参数或输出时同步改这个 workflow。
- 获准老师在网页「反馈」里写的原文（不在上面的汇总里）：`.github/workflows/feedback-inbox.yml` 由 Claude 的定时任务（白天每小时查「很急」的，每晚统一处理其余的）发 `repository_dispatch`（type `feedback-inbox`）触发，只取 `INBOX_TEACHERS` 列出的老师（登录邮箱 sha256，增删须产品负责人同意），按时间分页、默认不带截图和老师名单，在服务器上以只读事务查询并加密后才进日志。反馈的 `urgent`（提交时选「很急，影响使用」）也在结果里。改 `Feedback` 或 `User` 的字段名时同步改这里的查询。
- 反馈门铃：获准老师提交后，`lib/services/feedback-doorbell.service.ts` 在响应之后用只有 Issues 读写的钥匙（`FEEDBACK_DOORBELL_GH_TOKEN`，只下发正式站）改公开门铃议题的时间（不带内容），`.github/workflows/feedback-doorbell.yml` 据此叫醒 Claude 去走上面的加密通道取件。获准老师名单要和 `INBOX_TEACHERS` 一致（有测试核对）；钥匙或议题没配时什么都不做。

## 口径提醒

- 「打开」是去重后的次数，不是刷新次数；「用过的人」是这段时间有任何记录的人。
- 数据洞察页的「学生提问」视图也会算一次「数据洞察」打开。
- 反馈按提交时所在页面归功能，页面里的标签和弹窗归到页面本身的功能。
- AI 费用按用途统计，「任务洞察与教学建议」同时被任务 AI 洞察和数据洞察使用，所以单列一张表，不拆到功能上。
- 这批记录从上线当天开始累积，之前没有。

# 学生作答卡（试做功能 `student_card`）

来自第一条真实老师需求：模拟对话里学生左边和 AI 客户聊，右边边聊边填一张卡；老师批改时看到卡片和完整对话。第一个模板是「消费优化卡」（`spending_optimization` v1），之后的「财务分析表」按同样的方式加模板。开关与使用记录的通用规则见 [feature-flags.md](feature-flags.md)。2026-12-07 起默认对所有老师打开（`defaultRollout: "all"`），管理员可在「试做功能」页关闭或紧急停用；老师出题时自己选用，没选的任务不受影响。

## 数据放在哪里

| 位置 | 内容 | 说明 |
| --- | --- | --- |
| `SimulationConfig.studentCard` | 老师的设置（客户名、月收入、原月支出、目标月结余、0–8 项可选的预填类别与原金额） | 发布时随 `taskSnapshot` 冻结；老师没打开开关时服务端直接丢掉这个字段；12-15 之前的任务存的是两项空白预填 |
| `SimulationSubmission.studentCard` | `{ template, version, config, answer, check, checkedAt }` | 交卷时由服务端按冻结设置核对；`check` 只给老师，返回给学生前置空 |
| 浏览器 localStorage | 学生填到一半的卡 | 键在对话草稿键后加 `:card`，刷新不丢，交卷后清掉 |

## 规则（改动时要守住）

- 要优化哪些消费、几项，由学生根据对话自己定（老师 2026-12-15 反馈）：从老师预填的项（没有就一项空白）开始，可加可删，1–8 项。「引用到卡片」菜单可以引到某一项或新加一项。老师预填只是起点，学生能改能删，所以核对只看卡上的数，不按位置对回预填。
- 学生自己算，系统只核对：各项省多少、每月节省、月结余、结余率、目标缺口；按学生写的小数位比对。逻辑都在 `lib/student-card/spending.ts`（纯函数，单测覆盖）。
- 客户原话可以点选引用，也可以学生自己写（同一次反馈）。系统只标来源（引自第几句 / 在第几句找到 / 学生自己写的），自己写的和没写的都不算问题，不进批改摘要；发给 AI 客户时写成「理财经理记下的你的话」。
- 没选卡片的任务必须走完全不变的路径：聊天提示词由 `tests/ai-prompts/simulation-chat.snapshot.test.ts` 锁定，右栏仍是资产配置。
- 「发给客户确认」走聊天接口的 `card_submission` 消息类型：卡片文字由服务端按冻结设置和学生填的值生成，AI 回复多一个 `card_verdict`（confirmed / objection）决定卡片状态。没有卡片的任务、紧急停用时、没带卡片都返回 400，不能借这个通道调 AI。发送期间前端锁住卡片，客户表态只对应发出去的那一版。
- 紧急停用：学生端收起卡片、恢复原右栏，照常对话交卷；已交的卡片数据保留。

## 还没做

- AI 评分看卡片：等老师给出评价标准并选定是否让 AI 打初评分。接入时只在带卡片的任务里把卡片放进评分提示词，不带卡片的任务评分提示词保持逐字不变（加快照测试）。在那之前批改页注明「AI 初评分目前只看对话」。
- 第二个模板「财务分析表」：在 `lib/student-card/` 新增模板文件和 `template` 取值，复用面板、草稿、批改展示的结构。

## 主要文件

- 设置与核对：`lib/student-card/spending.ts`
- 学生右栏：`components/student-card/spending-card-panel.tsx`、`use-spending-card-draft.ts`
- 出题向导：`components/student-card/student-card-wizard-section.tsx`
- 批改与预览展示：`components/student-card/spending-card-review.tsx`
- 测试：`tests/student-card-*.test.ts`、`tests/api/chat-card.api.test.ts`

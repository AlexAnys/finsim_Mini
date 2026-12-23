# 成绩指标的口径（指标层）

体检 F3：以前同一个任务的均分在仪表盘、任务页、课程分析、数据洞察各算一遍，取整、算几次提交、怎么处理异常分都不一样，同一份测验能显示出三个不同的均分。现在成绩相关的指标只在 `lib/metrics/scores.ts` 定义一次，其他地方都调用它，各处只决定显示时保留几位小数。

## 口径

| 指标 | 定义 | 函数 |
|---|---|---|
| 得分率 | 得分 ÷ 满分 × 100，不取整 | `scorePercent` |
| 无效成绩 | 缺分、不是数字、满分不是正数、负分、超过满分 → 不计入任何统计，单独计数（页面提示「需核对」） | `scorePercent` 返回 null、`taskScoreStats().invalidCount` |
| 一个任务的成绩 | 按人：每个学生取最近一次已批改、分数有效的提交（同一人交多次只算最后一次） | `latestGradedPerStudent` |
| 任务均分、中位数、及格率、低分人数 | 都在上面那批人上算；满分都一样时另给原始分均分和满分（单个任务写「原始分/满分」，体检 D6） | `taskScoreStats` |
| 低分 / 及格 | 得分率低于 60% 算低分，不低于 60% 及格 | `LOW_SCORE_PERCENT`、`isLowPercent` |
| 分数分布 | 按得分率 6 档：<40、40-55、55-70、70-80、80-90、90+ | `SCORE_BANDS`、`scoreBandIndex` |
| 完成率 | 按人：交过的人数 ÷ 应交人数，封顶 100% | `submittedStudentCount`、`completionRate` |
| 学生自己的平均得分 | 所有已公布成绩逐份算得分率再平均，最后才取整（这是学生的历史，不只取最后一次） | `averagePercent`（`lib/utils/grades-transforms.ts` 包了一层取整） |
| 数据洞察「较上周」 | 现在的完成率 / 均分 − 截至上周日（北京时间）的同一个数；那之后发布的任务和之后交的作业不算进上周；上周交、之后才批的，只算交过，不算成绩（上周已公布过，或自动批改上周已完成、这周只是重新保存的，照样算） | `analytics-v2.service.ts` 的 `kpisAsOf` |
| 数据洞察「近 7 天 / 近 30 天」 | 只挑任务（这段时间发布、截止或新建的），任务里的提交全部算；明细名单用同一个范围。「成绩待发布」例外：数和名单都不看范围，很早批好没公布的也要列 | `buildInstanceWhere`、`getDateFromRange` |
| 任务页顶部漏斗 | 按人：知道名单时只算名单里的人；有一份有效成绩算已出分，否则有一份在批算批改中，剩下的（批改失败、需复核）要老师处理。旁边「需要你处理」按份数算，和处理进度面板一致 | `components/instance-detail/overview-utils.ts` 的 `overviewStats` |
| 离开班级的学生 | 任务页漏斗和数据洞察不算；任务「数据分析」、导出表和首页均分还算他们交过的成绩 | `overviewStats`、`analytics-v2.service.ts` |
| 各维度均分 | 每人先算这一项的得分率，再平均，乘现在的满分（老师改过满分时，旧批改也能一起算）。「维度短板排名」用同一个算法；还没有人批过的维度写「还没有数据」 | `lib/utils/task-frozen-criteria.ts` 的 `dimensionAverage` |
| 待批改（首页、课程卡片） | 份数：排队、批改中、批改失败（自动重批也没成，要老师处理） | `dashboard.service.ts`、`teacher-courses-transforms.ts` |
| 仪表盘和课程卡片的均分 | 各任务均分再平均，均分是 0 的任务也算 | `buildKpiSummary`、`buildCourseMetrics`、`buildClassPerformance` |
| 仪表盘「较上周」 | 本周批改的所有成绩的平均得分率 − 上周的（按批改时间，不按人） | `teacher-dashboard-transforms.ts` 用 `scorePercent` |

取整只在显示时做：任务均分一位小数（原始分）或两位（仪表盘内部百分制），学生均分取整数。

## 谁在用

- 教师仪表盘：`lib/services/dashboard.service.ts` 的 `computeLiveAnalytics`（任务均分、原始分、低分人数），`lib/utils/teacher-dashboard-transforms.ts`（薄弱任务、较上周、趋势）
- 任务详情「数据分析」：`components/instance-detail/analytics-utils.ts`
- 课程「数据分析」标签：`components/course/course-analytics-tab.tsx` 的 `summarizeInstanceScores`、`buildStudentRanking`；展开任务时的分布来自 `app/api/lms/task-instances/[id]/insights/route.ts`
- 数据洞察：`lib/services/analytics-v2.service.ts` 的 `normalizeScore`（得分率保留一位小数）和及格/低分线
- 给 AI 的统计：`lib/services/insight-statistics.ts`、`scope-insights.service.ts`、`scope-drilldown.service.ts`
- 学生成绩页、课程页、仪表盘：`lib/utils/grades-transforms.ts`
- 两周功能评审的使用汇总（「这段时间交的作业」）：`lib/services/usage-report.service.ts` 的 `summarizeTaskOutcomes`（每个任务每人取最近一次有效成绩，再合在一起算平均得分率和低于 60% 的人次；「失败后还没成绩」= 这个任务批改失败过、到现在还没有有效成绩的人）

## 对账

- `tests/metrics-reconciliation.test.ts`：同一批成绩（有人交两次、有超过满分的、有没批的）喂给上面每个地方，数字必须和 `taskScoreStats` 一致。新增一个算均分、低分、及格率或分布的地方，就在这里加一段。
- `tests/e2e/pilot/metric-reconciliation.spec.ts`：真浏览器里对照页面和数据库。
- 上线后每小时一次：`lib/services/stats-check.service.ts` 用 SQL 直接重算，和页面用的函数比，对不上自动开问题单（[feature-watch.md](feature-watch.md)）。

## 改口径

改 `lib/metrics/scores.ts`、`tests/metrics-scores.test.ts` 和 `lib/services/stats-check.service.ts` 里的 SQL（它故意另写一遍，不改会当成算错开单），跑对账测试看哪些页面跟着变了，再更新本文。不要在页面或服务里另写 `score / maxScore * 100` 或 `< 60`。

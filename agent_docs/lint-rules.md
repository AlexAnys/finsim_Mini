# 从自己犯过的错来的检查

`npm run lint` 每次都查，CI 不过就合不了。报错信息直接写怎么改对，不用回来看这份说明。

| 规则 | 拦什么 | 以前犯过几次 |
| --- | --- | --- |
| `finsim/beijing-date` | `toISOString().slice(0, 10)`：北京时间早上 8 点前，日期早一天 | 4 |
| `finsim/no-server-local-time` | 服务器上用 `getDay()`、`getHours()` 这类，跟着机器时区走 | 同上 |
| `finsim/enter-key-ime` | 直接判断按了回车：用拼音选字时会把半句话发出去 | 2，写规则时又查出 1 处 |
| `finsim/quiz-options-reader` | 各处自己兼容两种测验选项写法，漏一种就把对的判成错的 | 5 |
| `finsim/storage-key-needs-user` | 浏览器里存东西，键里没有用户编号：共用电脑时下一个人看得到 | 2，写规则时又查出 1 处 |
| `finsim/course-class-name` | 直接读 `course.class.name`：新建的课只有 `classes`，班级名会空着，或整页崩掉 | 4 到 5 |
| `finsim/test-runs-product-code` | 测试没运行任何网站代码：测自己抄的一份，或只在源码里找字 | 181 项 |

规则在 `eslint-rules.config.mjs`，每条的正反例子在 `tests/eslint-rules.test.ts`。另外三项要跑起来才知道，做成了测试：错误码都要有中文说明（`tests/error-codes.test.ts`），新接口要写明外人能不能用（`tests/e2e/pilot/outsiders.spec.ts`），修改用的校验规则不冒出没传的默认值（`tests/update-schemas.test.ts`）。

## 修完一个 bug，要不要加一条

同一种错会在别处再犯，才加。按这个顺序选，前面的能做就不用后面的：

1. 改设计或类型，让它写不出来。
2. 加一条规则：看一眼代码就认得出，几乎不误报。报错写清怎么改。
3. 加一项测试：要跑起来才知道。先看它在修复前失败。
4. 都不行才写进 [.harness/lessons.md](../.harness/lessons.md)，先看有没有能合并的旧条目。

加规则时三样都要有：`tests/eslint-rules.test.ts` 里的正反例子；全仓库跑一遍，改掉真犯规；误报多就别加。确实不适用的那一行，用 `// eslint-disable-next-line finsim/规则名 -- 理由`。

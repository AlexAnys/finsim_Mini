# 新功能模板：一个功能一个文件夹

体检 F4。现在一个功能的代码散在 `components/<名字>/`、`lib/<名字>/`、`lib/services/`、`lib/validators/`、`lib/ai/prompts/` 好几处（例如学生作答卡分在 5 个目录），改一个功能要先找齐文件，下线一个功能也删不干净。新功能从一开始就放在一个文件夹里。

## 放法

```
features/<key>/          key 和功能目录（lib/features/catalog.ts）里的一样
  README.md              是什么、给谁、需求来源、怎样算用起来、验收、开关、改动记录
  index.ts               页面和组件从这里导入：类型、校验、组件（浏览器也能用的东西）
  schema.ts              输入校验（zod）
  server.ts              业务逻辑：权限、开关、使用记录；路由只调它
  components/            界面
tests/features/<key>.test.ts
app/...                  页面和接口仍按 Next.js 放在 app/ 下，只做转发
```

规则（`tests/feature-folders.test.ts` 检查）：

- 文件夹名必须是功能目录里登记过的 key，必须有 `README.md` 和 `index.ts`。
- `index.ts` 不导出 `server.ts`、数据库或服务层代码，免得服务端代码被打进浏览器。
- 文件夹外只从 `@/features/<key>`（页面、组件）或 `@/features/<key>/server`（接口、服务）导入，不伸手进文件夹里面。
- 三层结构不变：接口校验参数、查权限后调 `server.ts`；`server.ts` 出错 `throw new Error("CODE")`。

## 新建

```bash
node scripts/dev/new-feature.mjs <key> <中文名> [--area teacher|student] [--flag]
```

只新建文件，不动已有文件；最后打印要贴进功能目录的条目（带 `--flag` 时还提醒去 `lib/features/registry.ts` 加试做开关）。然后：

1. 把条目贴进 `lib/features/catalog.ts`，写好 `summary`、`usedWhen`、地址或 `hostPages`、要记的动作（服务端成功后记的同时写进 `serverActions`）。
2. 老师提的需求一般带 `--flag`：默认关，负责人本人开口后只开给提出的老师（见 [feature-flags.md](feature-flags.md)），用熟、反馈好再开给所有人。
3. 要入口就在目录条目加 `entries`（侧边栏、课程标签、顶栏，见 [feature-catalog.md](feature-catalog.md)），开关没打开时入口自动隐藏。
4. 先把 `tests/features/<key>.test.ts` 的 todo 写成真测试，再实现；成绩相关的数字从 `lib/metrics/scores.ts` 取（见 [metrics.md](metrics.md)）。
5. `README.md` 的「改动记录」每次改动加一行，功能评审时看它。

## 老功能随修随搬

不一次性大搬家。下次为新需求改某个老功能时，先单独一个 `refactor:` 提交把它的文件搬进 `features/<key>/`（只搬不改，测试照过），再在后面的提交里做改动。只修 bug 时不搬，按最小改动修。搬的时候顺手补上 `README.md`。

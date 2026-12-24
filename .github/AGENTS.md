# .github 目录约定

这里是 CI、上线检查和审批清单。根目录 `AGENTS.md` 的规则同样适用；本文件只补充门禁相关的审查规则。

## Code Review Rules

- 检查候选版本与验证证据是否一致。完整路径不得把 skipped、缺失、取消、旧提交或仍在运行的检查当作已完成验证；纯文档只按 `.github/scripts/change_policy.py` 允许的范围豁免。
- 检查公开输出。仓库、Actions 日志和 artifact 都是公开的：不得把私人反馈、师生资料、凭据或未筛选的日志、配置、查询结果写进日志、PR 评论或测试附件。这类输出只能在服务器上加密后再打印，规则见 `.github/scripts/tests/test_public_outputs.py`。
- 检查门禁能否被自己绕过。修改 workflow、检查脚本、迁移审批清单或上线放行条件的 PR，不能用同一个 PR 证明自己已获授权；放宽检查、扩大密钥可用范围、跳过 staging 都要明确指出。
- 检查回退边界。应用自动退回不会撤销数据库迁移；会改动数据的步骤必须在体检通过前可以停下，或者写明恢复办法。
- 检查 `merge-gate`。它只经 `issue_comment`、`repository_dispatch` 和 `workflow_run` 以 main 的版本运行（PR 的变化由 `merge-gate-relay.yml` 转发：本仓库分支发 dispatch，fork 的 PR 经 `workflow_run` 按 fork 分支和提交找回 PR），不得 checkout、安装或执行 PR 里的代码；放宽第一档、减少第二档或第三档条件、放宽第三档同意的认定（渠道、记录格式、版本核对），或让 PR 能影响自己的判定，都是改门禁本身，按 main 上的规矩同意（AGENTS.md「十」），不能用 PR 自己带来的。

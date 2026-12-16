#!/usr/bin/env python3
"""merge-gate: may this PR merge without the owner? (tier-1 auto-merge trial, owner approved 2026-12-16)

Tier 1 merges on its own once Codex, a separate account, has reviewed the final change and the
required quality + staging-deploy checks pass: bug fixes with tests, refactors, interface polish and
new features that stay off by default (plus test-only changes, docs and reverts). Everything that
touches grading, permissions or data, account security, the main flow's defaults or entries,
spending, or the gate itself is tier 2 and waits for the owner.

The rules here are deliberately simple path and line checks that err towards tier 2. What they
cannot see (product direction, a behaviour change hidden in an ordinary file) is left to the
reviewer, whose rules are in AGENTS.md "Code Review Rules". The workflow runs this file from main
and only reads the PR through the API, so a PR cannot change how it is judged.
"""
import argparse
import base64
import json
import re
import subprocess
import sys

CONTEXT = "merge-gate"
CODEX = "chatgpt-codex-connector[bot]"
STATE_MARK = "codex-review-state:v1"
TIER_LABELS = {1: "tier-1", 2: "tier-2"}
OWNER_APPROVED = "owner-approved"   # added only after the owner's explicit approval, quoted in the PR body
NEEDS_OWNER = "needs-owner"         # any agent or reviewer can push a PR to tier 2
TEACHER_FEEDBACK = "teacher-feedback"
CATALOG = "lib/features/catalog.ts"
REGISTRY = "lib/features/registry.ts"

TYPES = {
    "fix": "带测试的问题修复", "refactor": "重构", "perf": "重构", "style": "界面打磨", "ui": "界面打磨",
    "feat": "默认关闭的新功能", "test": "补测试", "docs": "说明文字", "revert": "撤回",
}

# (pattern on the path, reason, also for test files). Old paths of renamed files are checked too.
RED_PATHS = [
    (r"^\.github/|(^|/)AGENTS\.md$|^CLAUDE\.md$|^\.claude/|^\.harness/|^\.codex/", "改了门禁或 Agent 规则", True),
    (r"^agent_docs/(validation-routing|deployment)\.md$", "改了门禁或 Agent 规则", True),
    (r"(^|/)Dockerfile|^\.dockerignore$|^docker-compose|^scripts/ops/", "改了部署或服务器脚本", True),
    (r"^package(-lock)?\.json$|^next\.config\.|^tsconfig\.json$|^(vitest|playwright|eslint)\.config\.|^tests/e2e/infra/",
     "改了依赖、构建或测试配置", True),
    (r"^prisma/|\.sql$", "改了数据库", True),
    (r"^lib/auth/|^app/api/auth/|^app/\(auth\)/|^app/api/users/|^middleware\.ts$", "碰到登录、账号或权限", False),
    (r"(access|permission|guard|password|session|secret)[^/]*$", "碰到登录、账号或权限", False),
    (r"^lib/services/(grading|ai-grade-validation|release|submission|quiz-attempt|quiz-adaptive)\b",
     "碰到评分、提交或成绩公布", False),
    (r"^lib/(metrics|student-card|simulation)/|(grading|grade|score|rubric|evaluat)[^/]*$", "碰到评分或成绩口径", False),
    (r"^lib/ai/|^lib/services/ai[-.]|^\.env", "碰到 AI 调用或配置（花钱）", True),
    (r"^app/api/cron/|^lib/features/entries\.ts$", "碰到定时任务或入口生成", False),
]

# (pattern on an added or removed line of a non-test file, reason)
RED_LINES = [
    (r"\b(requireRole|requireAuth|assert\w*Access|canAccess\w*)\(", "改了权限检查"),
    (r"\b(prisma|tx)\.\w+\.(delete|deleteMany|updateMany)\(|\$executeRaw|\$queryRawUnsafe|\bTRUNCATE\b|\bDROP\s+TABLE\b",
     "删改已有数据"),
    (r"\b(aiGenerateText|aiGenerateJSON|chatReply|chatReplyStream|evaluateSimulation|generateText|generateObject|streamText)\(",
     "新增或改动 AI 调用（花钱）"),
]

TEST_FILE = re.compile(r"(^|/)tests?/|\.(test|spec)\.(t|j)sx?$")
TEST_CASE = re.compile(r"(^|[^\w.])(it|test)(\.each\([^)]*\))?\(")
WEAKENED = re.compile(r"\.(skip|only|fixme|todo)\(|\b(xit|xdescribe|xtest)\(")


def title_type(title):
    """(type, reason). Conventional-commit type of the PR title, or a reason it is not tier 1."""
    if re.match(r'^Revert "', title):
        return "revert", None
    match = re.match(r"^([a-z]+)(\([^)]*\))?(!)?:\s*\S", title)
    if not match:
        return None, "标题没有写改动类型（如 fix: / refactor: / style: / feat:）"
    kind, breaking = match.group(1), match.group(3)
    if breaking:
        return kind, "标题标了不兼容改动（!）"
    if kind not in TYPES:
        return kind, f"类型 {kind} 不在第一档"
    return kind, None


def changed_lines(patch):
    """(added, removed) lines of a unified diff, each as (new_line_number or None, text)."""
    added, removed, new_no = [], [], 0
    for line in (patch or "").splitlines():
        hunk = re.match(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@", line)
        if hunk:
            new_no = int(hunk.group(1))
            continue
        if line.startswith("+"):
            added.append((new_no, line[1:]))
            new_no += 1
        elif line.startswith("-"):
            removed.append((None, line[1:]))
        elif not line.startswith("\\"):
            new_no += 1
    return added, removed


def catalog_blocks(text):
    """Feature blocks of the catalog as (first_line, last_line, block_text), 1-based and inclusive."""
    lines = text.splitlines()
    starts = [i for i, line in enumerate(lines) if re.search(r'\{\s*key:\s*"', line)]
    blocks = []
    for n, start in enumerate(starts):
        end = starts[n + 1] if n + 1 < len(starts) else len(lines)
        blocks.append((start + 1, end, "\n".join(lines[start:end])))
    return blocks


def catalog_reasons(patch, catalog_text):
    """(reasons, flagged). Entries may only be added inside a feature that has a flag (flagged=True
    then); entries and flags are never removed."""
    added, removed = changed_lines(patch)
    reasons, flagged = [], False
    if any(re.search(r"\bplace:|\bflag:", text) for _, text in removed):
        reasons.append("拿掉或改了功能入口、开关")
    blocks = catalog_blocks(catalog_text or "")
    for line_no, text in added:
        if not re.search(r"\bplace:", text):
            continue
        block = next((b for b in blocks if b[0] <= line_no <= b[1]), None)
        if block is None or not re.search(r"\bflag:", block[2]):
            reasons.append("给没有开关的功能加了入口")
            break
        flagged = True
    return reasons, flagged


def classify(title, labels, files, catalog_text=None):
    """{'tier': 1|2, 'category': str|None, 'reasons': [...], 'blocking': bool}.

    files: the PR files API entries (filename, status, patch, previous_filename).
    blocking marks fewer or skipped tests: shown as a failure rather than a wait.
    """
    reasons, blocking = [], False
    kind, why = title_type(title)
    if why:
        reasons.append(why)
    if TEACHER_FEEDBACK in labels:
        reasons.append("老师网页反馈触发的改动，上线前先报告负责人")
    if NEEDS_OWNER in labels:
        reasons.append("有人标了「要负责人看」")

    tests_added = False
    flag_evidence = False
    for entry in files:
        paths = [entry.get("filename", "")] + ([entry["previous_filename"]] if entry.get("previous_filename") else [])
        name = paths[0]
        is_test = bool(TEST_FILE.search(name))
        for path in paths:
            for pattern, reason, tests_too in RED_PATHS:
                if (tests_too or not is_test) and re.search(pattern, path):
                    reasons.append(f"{reason}：{path}")
        patch = entry.get("patch")
        if patch is None and entry.get("status") != "removed" and not is_test:
            reasons.append(f"看不到逐行改动（文件太大或是二进制）：{name}")
            continue
        added, removed = changed_lines(patch)
        if is_test:
            if entry.get("status") == "removed":
                reasons.append(f"删了测试文件：{name}")
                blocking = True
            elif sum(bool(TEST_CASE.search(t)) for _, t in removed) > sum(bool(TEST_CASE.search(t)) for _, t in added):
                reasons.append(f"测试用例变少了：{name}")
                blocking = True
            if any(WEAKENED.search(t) for _, t in added):
                reasons.append(f"跳过或只跑部分测试：{name}")
                blocking = True
            if added:
                tests_added = True
            continue
        for pattern, reason in RED_LINES:
            if any(re.search(pattern, t) for _, t in added + removed):
                reasons.append(f"{reason}：{name}")
        if name == REGISTRY:
            if any(re.search(r'defaultRollout:\s*"all"', t) for _, t in added):
                reasons.append("新功能默认对所有人打开")
            if any(re.search(r'\bkey:\s*"', t) for _, t in added):
                flag_evidence = True
        if name == CATALOG:
            found, flagged = catalog_reasons(patch, catalog_text)
            reasons.extend(found)
            if flagged or any(re.search(r"\bflag:", t) for _, t in added):
                flag_evidence = True
        if any("isFeatureEnabled(" in t for _, t in added):
            flag_evidence = True

    if kind == "fix" and not tests_added:
        reasons.append("问题修复没有带测试")
    if kind == "feat" and not flag_evidence:
        reasons.append("新功能看不出默认关闭（没有新开关，也没有按开关判断）")
    reasons = list(dict.fromkeys(reasons))
    return {"tier": 2 if reasons else 1, "category": TYPES.get(kind), "reasons": reasons, "blocking": blocking}


def codex_state(comments):
    """The latest code_review state Codex wrote in its summary comment, or None."""
    latest = None
    for comment in comments:
        user = comment.get("user") or {}
        body = comment.get("body") or ""
        if user.get("login") != CODEX or user.get("type") != "Bot" or STATE_MARK not in body:
            continue
        match = re.search(re.escape(STATE_MARK) + r"\s*(\{.*?\})\s*-->", body, re.S)
        if not match:
            continue
        try:
            state = json.loads(match.group(1)).get("code_review") or {}
        except ValueError:
            continue
        stamp = comment.get("updated_at") or comment.get("created_at") or ""
        if latest is None or stamp >= latest[0]:
            latest = (stamp, state)
    return latest[1] if latest else None


def review_status(state, head, same_change):
    """(covered, why_not). same_change(reviewed_sha, head) says whether two commits carry the same net change."""
    if not state or not state.get("commit_sha"):
        return False, "等 Codex 审查"
    if state.get("status") != "completed":
        return False, "Codex 还在审"
    reviewed = state["commit_sha"]
    if reviewed != head and not same_change(reviewed, head):
        return False, "等 Codex 审到这一版"
    if state.get("has_unresolved_findings") is not False:
        return False, "Codex 提的问题还没解决"
    return True, None


def verdict(result, labels, body, covered, why_not):
    """(state, description) for the merge-gate commit status."""
    approved = OWNER_APPROVED in labels and "合并许可" in (body or "")
    if result["tier"] == 2 and not approved:
        if result["blocking"]:
            return "failure", f"第二档，不能自动合并：{result['reasons'][0]}"
        return "pending", f"第二档，等负责人：{result['reasons'][0]}"
    if not covered:
        return "pending", why_not
    if result["tier"] == 2:
        return "success", "负责人已同意，Codex 已审到这一版"
    return "success", f"第一档（{result['category']}），Codex 已审到这一版"


def keep_auto_merge(state, tier, approved, gate_required):
    """Auto-merge stays on only when the gate itself would stop a premature merge."""
    if state == "success":
        return True
    if tier == 2 and not approved:
        return False
    return gate_required and state == "pending"


# ---------- GitHub and git ----------

def run(*args, check=True):
    return subprocess.run(args, check=check, capture_output=True, text=True)


def gh_json(path):
    return json.loads(run("gh", "api", path).stdout)


def gh_pages(path, limit=30):
    items = []
    for page in range(1, limit + 1):
        sep = "&" if "?" in path else "?"
        chunk = gh_json(f"{path}{sep}per_page=100&page={page}")
        items.extend(chunk)
        if len(chunk) < 100:
            break
    return items


def net_patch_id(sha):
    if run("git", "cat-file", "-e", f"{sha}^{{commit}}", check=False).returncode != 0:
        run("git", "fetch", "--quiet", "--no-tags", "origin", sha, check=False)
    base = run("git", "merge-base", "origin/main", sha, check=False).stdout.strip()
    if not base:
        return None
    diff = run("git", "diff", "--binary", "--full-index", base, sha, check=False).stdout
    ids = subprocess.run(["git", "patch-id", "--verbatim"], input=diff, capture_output=True, text=True).stdout.split()
    return ids[0] if ids else None


def same_net_change(reviewed, head):
    """True when head only differs from the reviewed commit by catching up with main."""
    left, right = net_patch_id(reviewed), net_patch_id(head)
    return bool(left) and left == right


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--pr", type=int, required=True)
    parser.add_argument("--target-url", default="")
    parser.add_argument("--dry-run", action="store_true", help="只打印判定，不写状态、标签，不关自动合并")
    args = parser.parse_args()
    repo, number = args.repo, args.pr

    pr = gh_json(f"repos/{repo}/pulls/{number}")
    if pr.get("state") != "open":
        print(f"PR #{number} 已关闭，不判定")
        return
    head = pr["head"]["sha"]
    labels = [label["name"] for label in pr.get("labels", [])]
    files = gh_pages(f"repos/{repo}/pulls/{number}/files")
    catalog_text = None
    if any(f.get("filename") == CATALOG and f.get("status") != "removed" for f in files):
        content = gh_json(f"repos/{repo}/contents/{CATALOG}?ref={head}").get("content", "")
        catalog_text = base64.b64decode(content).decode("utf-8", "replace")
    result = classify(pr.get("title", ""), labels, files, catalog_text)

    run("git", "fetch", "--quiet", "--no-tags", "origin", f"+refs/pull/{number}/head:refs/remotes/pr/{number}", check=False)
    comments = gh_pages(f"repos/{repo}/issues/{number}/comments")
    covered, why_not = review_status(codex_state(comments), head, same_net_change)
    state, description = verdict(result, labels, pr.get("body"), covered, why_not)
    if pr.get("draft") and state == "success":
        description = "草稿：" + description

    if not args.dry_run:
        run("gh", "api", "-X", "POST", f"repos/{repo}/statuses/{head}", "-f", f"state={state}", "-f", f"context={CONTEXT}",
            "-f", f"description={description[:140]}", "-f", f"target_url={args.target_url}")
        tier_label, other = TIER_LABELS[result["tier"]], TIER_LABELS[3 - result["tier"]]
        run("gh", "api", "-X", "POST", f"repos/{repo}/issues/{number}/labels", "-f", f"labels[]={tier_label}", check=False)
        if other in labels:
            run("gh", "api", "-X", "DELETE", f"repos/{repo}/issues/{number}/labels/{other}", check=False)

    protection = gh_json(f"repos/{repo}/branches/{pr['base']['ref']}").get("protection") or {}
    gate_required = CONTEXT in ((protection.get("required_status_checks") or {}).get("contexts") or [])
    approved = OWNER_APPROVED in labels and "合并许可" in (pr.get("body") or "")
    auto_merge_off = pr.get("auto_merge") and not keep_auto_merge(state, result["tier"], approved, gate_required)
    if auto_merge_off and not args.dry_run:
        turned_off = run("gh", "api", "graphql", "-f", "query=mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){clientMutationId}}",
                         "-f", f"id={pr['node_id']}", check=False).returncode == 0
        auto_merge_off = "已关闭这个 PR 的自动合并" if turned_off else "没能关掉这个 PR 的自动合并"

    print(f"## merge-gate PR #{number} @ {head[:7]}\n")
    print(f"- 结果：{state}，{description}")
    print(f"- 档位：第{'一' if result['tier'] == 1 else '二'}档" + (f"（{result['category']}）" if result["category"] else ""))
    for reason in result["reasons"]:
        print(f"  - {reason}")
    note = f"；{auto_merge_off}" if isinstance(auto_merge_off, str) else ("；应关闭自动合并" if auto_merge_off else "")
    print(f"- merge-gate 是否已是必需检查：{'是' if gate_required else '否'}{note}")


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        print(f"merge-gate 出错：{' '.join(error.cmd[:3])} → {error.returncode}\n{error.stderr}", file=sys.stderr)
        sys.exit(1)

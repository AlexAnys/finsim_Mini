#!/usr/bin/env python3
"""merge-gate: is everything there that a PR needs before it merges? (AGENTS.md「十」到「十二」)

Every PR needs Codex, a separate account, and an agent that did not write it to have read the final change. Most need no
more. The rest also need consent to this version, recorded in the PR body: the product owner's ("由产品负责人同意"), and
for some the owner's own as well. A PR that needs consent never merges on its own.

The path and line rows below are deliberately simple and err towards asking. What they cannot see (product direction, a
behaviour change hidden in an ordinary file, spending, sending something out) is left to the reader, whose statement can
ask for either consent. Consent and reviews carry over when the branch only catches up with main (caught_up_with_main),
not after a content push. GitHub cannot tell who wrote a line: that rests on agents recording honestly.

The workflow runs this file from main and only reads the PR through the API, so a PR cannot change how it is judged.
"""
import argparse
import datetime
import json
import re
import subprocess
import sys

CONTEXT = "merge-gate"
CODEX = "chatgpt-codex-connector[bot]"
STATE_MARK = "codex-review-state:v1"
OWNER = "AlexAnys"
PRODUCT, OWNER_HIMSELF = 1, 2       # whose consent a PR needs; the owner's own always comes with the product owner's
ASKING_LABELS = {"needs-owner": "有人标了 needs-owner", "teacher-feedback": "老师网页反馈触发的改动"}
WAITS_LABEL = "needs-consent"       # the gate's own mark, for feature_fix_call.py and for people
# "合并许可：2026-12-24 05:20 UTC 在 Claude Duet 由产品负责人同意，版本 <sha>", without 由产品负责人 when it is the owner himself.
CHANNELS = ("Claude Code", "Claude Duet", "飞书")
FEISHU_REF = re.compile(r"^finsim-feedback#\d+$")   # 飞书 consent is first recorded on that private issue
CONSENT_LINE = re.compile(r"^[ \t]*合并许可：\s*(?P<day>\d{4}-\d{2}-\d{2})[ T](?P<time>\d{2}:\d{2})(?::\d{2})?\s*(?:UTC|Z)\s*在\s*"
                          r"(?P<channel>[^，,\n]+?)\s*(?P<product>由产品负责人)?\s*同意(?:[，,]\s*见\s*(?P<ref>[^，,\s]+))?"
                          r"[，,]\s*版本\s*(?P<sha>[0-9a-f]{40})\s*$", re.M)
LARGE_PR = 100
APPROVALS = ".github/migration-approvals.txt"
REGISTRY = "lib/features/registry.ts"

TYPES = {
    "fix": "带测试的问题修复", "refactor": "重构", "perf": "重构", "style": "界面打磨", "ui": "界面打磨",
    "feat": "新功能", "test": "补测试", "docs": "说明文字", "revert": "撤回",
}

# Reasons of the rows added on 2026-12-22, which only ever ask for more: grade and permission code under names the older
# rows do not see (every API file is called route.ts, most checks are not called assert…Access). The line rows leave out
# documents and screens, where the words only label something; of the .tsx files only the layouts check who may enter.
# GradeCoverageTests in tests/test_merge_gate.py reads the app code for files and helpers these rows miss.
GRADE_SURFACE = "碰到成绩相关的接口、服务或统计"
VISIBILITY = "改了权限判断或可见范围"
RAISED_REASONS = {GRADE_SURFACE, VISIBILITY}
ONLY_SHOWS = re.compile(r"\.md$|(?<!/layout)\.tsx$")

# (pattern on the path, reason, also for test files). Old paths of renamed files are checked too.
RED_PATHS = [
    (rf"^{re.escape(APPROVALS)}$", "改了数据库改动的审批清单", True),
    (r"^\.github/|(^|/)AGENTS\.md$|^CLAUDE\.md$|^agent_docs/validation-routing\.md$", "改了合并规则", True),
    (r"^\.claude/|^\.harness/|^\.codex/|^agent_docs/deployment\.md$", "改了 Agent 规则或部署说明", True),
    (r"(^|/)Dockerfile|^\.dockerignore$|^docker-compose|^scripts/ops/", "改了部署或服务器脚本", True),
    (r"^package(-lock)?\.json$|^next\.config\.|^tsconfig\.json$|^(vitest|playwright|eslint|postcss)[\w.-]*\.config\.|^tests/e2e/infra/",
     "改了依赖、构建或测试配置", True),
    (r"^prisma/|\.sql$", "改了数据库或数据迁移", True),
    # Importing a class list creates accounts and sets their first passwords.
    (r"^lib/auth/|^app/api/auth/|^app/\(auth\)/|^app/api/users/|^middleware\.ts$|^lib/services/roster|^lib/validators/roster", "碰到登录、账号或权限", False),
    (r"(access|permission|guard)[^/]*$", "碰到权限或数据范围", False),
    (r"(password|session|secret)[^/]*$", "碰到登录、账号或权限", False),
    (r"^lib/services/(grading|ai-grade-validation|release|submission|quiz-attempt|quiz-adaptive)\b",
     "碰到评分、提交或成绩公布", False),
    (r"^lib/(metrics|student-card|simulation)/|(grading|grade|score|rubric|evaluat)[^/]*$", "碰到评分或成绩口径", False),
    # API folders by folder name; what is graded and by which points, answers and criteria; grading jobs; statistics.
    (r"^app/api/(submissions|async-jobs|tasks|ai/chat|ai/evaluate)/|^app/api/lms/(task-instances|quiz-questions|dashboard)/"
     r"|^app/api/.*/adaptive-quiz/|^(app/api|lib)/(.*/)?[^/]*(grade|grading|release|score)[^/]*/|^lib/learning/"
     r"|^lib/validators/(submission|task)|^lib/utils/(quiz-question-payload|task-)"
     r"|^lib/services/(task\.service|task-instance|task-version|question-bank|import-job|document-ingestion|async-job"
     r"|dashboard|analytics|insight|scope-|weekly-insight|instance-objective-stats|stats-)", GRADE_SURFACE, False),
    # student-task-view strips answers before students see a task; feature-flag decides who gets a feature.
    (r"^lib/utils/student-task-view|^lib/services/feature-flag", VISIBILITY, False),
    # The register form's schema says which roles may sign up; proxy.ts is what Next now calls middleware.ts.
    (r"^lib/validators/auth|^proxy\.ts$", "碰到登录、账号或权限", False),
    (r"^lib/ai/|^lib/services/ai[-.]|^\.env", "碰到 AI 调用或配置（花钱）", True),
    (r"^lib/features/(catalog|registry)\.ts$", "改了功能入口或开关", False),
    (r"^app/api/cron/|^lib/features/entries\.ts$", "碰到定时任务或入口生成（主流程）", False),
]

# (pattern on an added or removed line of a non-test file, reason)
RED_LINES = [
    (r"\b(requireRole|requireAuth|assert\w*Access|canAccess\w*)\(", "改了权限检查"),
    # Any assertX(), the helpers that narrow a query to one person's rows or strip what students may not see, and the
    # same checks and filters written inline.
    (r"\b(assert[A-Z]\w*|isAuthorized\w*|isStudentIn\w*|getSession|getCourseActorRole|studentTaskView|strip\w*ForStudent"
     r"|(teacher|student|managed|course|unreleased)\w*(Scope|Filter|Where))\("
     r"|\bFORBIDDEN\b|\b(user|viewer)\??\.role\s*[!=]==?|\b(createdBy|creatorId|ownerId|teacherId|studentId)\s*[!=]==?"
     r"|\bfilters\.(classId|teacherId|createdBy|studentId|userId|status)\s*=[^=]|\bsome:\s*\{\s*(classId|teacherId)\b"
     r"|\bwhere\b.*\b(createdBy|creatorId|ownerId|teacherId|studentId|classId|userId)\b|\banonymous\s*\?[^:.]", VISIBILITY),
    # When a grade is published or held back, and any read or write of the rows that hold work and grades.
    (r"\b(releasedAt|releaseSuppressedAt|autoReleaseAt|releaseMode|reviewReason)\b|\bsubmissions\s*:\s*\{"
     r"|\b(submission|simulationSubmission|quizSubmission|subjectiveSubmission|quizAttempt)"
     r"\.(find|count|aggregate|groupBy|create|update|upsert)\w*\(", GRADE_SURFACE),
    (r"\bpasswordHash\b", "碰到登录、账号或权限"),
    (r"\b(prisma|tx)\.\w+\.(delete|deleteMany|updateMany)\(|^\s*\.((deleteMany|updateMany)\(|delete\(\s*(\{|$))|\$executeRaw|\$queryRawUnsafe|\bTRUNCATE\b|\bDROP\s+TABLE\b",
     "删改已有数据"),
    (r"\b(aiGenerateText|aiGenerateJSON|chatReply|chatReplyStream|evaluateSimulation|generateText|generateObject|streamText)\(",
     "新增或改动 AI 调用（花钱）"),
]

# A PR held back only by these is cleared by its reader, given tests (the owner, 2026-12-19): repairs and tightening that
# touch grading or permissions. RAISED_REASONS alone need no test: such a PR passed before those rows.
REVIEWABLE_REASONS = {"碰到评分、提交或成绩公布", "碰到评分或成绩口径", "改了权限检查", "碰到权限或数据范围"}
REVIEWABLE_KINDS = {"fix", "refactor", "perf", "test"}
# What a reader writes about a version, having read all of it. A line that asks for consent stands, whoever writes what
# later, until he changes his own comment or the consent comes after it.
SAYS = {"不用点头": 0, "要产品负责人同意": PRODUCT, "要负责人本人同意": OWNER_HIMSELF}
REVIEW_LINE = re.compile(r"^[ \t]*独立审查[:：]\s*(?P<who>[^，,\n<>]{2,40}?)\s*[，,]\s*版本\s*(?P<sha>[0-9a-f]{40})\s*[，,]"
                         rf"\s*(?P<says>{'|'.join(SAYS)})\s*[，,]\s*理由[:：]\s*(?P<why>[^\s<][^\n]{{9,}})$", re.M)
# Descriptions for people, and tests: only these need no second reader. Not the files that tell agents what to do. Kept
# here, not shared with change_policy.py: a PR that edits that file must not change how the gate judges.
ONLY_WORDS_OR_TESTS = re.compile(r"^(?!(.*/)?(AGENTS|CLAUDE|SKILL)\.md$|agent_docs/(deployment|validation-routing)\.md$)"
                                 r"(README\.md$|(docs|agent_docs)/.*\.md$|tests/|.*\.(test|spec)\.[jt]sx?$)")
# An exact revert needs no consent, except where putting the old text back loosens a rule or an account check, opens a
# trial feature or leaves the database behind.
REVERT_ASKS = {"改了合并规则", "改了 Agent 规则或部署说明", "改了数据库或数据迁移", "碰到登录、账号或权限", "改了功能入口或开关",
               "把功能打开给所有人", "改了数据库改动的审批清单"}

TEST_FILE = re.compile(r"^tests/|\.(test|spec)\.(t|j)sx?$|^\.github/scripts/tests/")
TEST_CASE = re.compile(r"(^|[^\w.])(it|test)(\.each\([^)]*\))?\(")
WEAKENED = re.compile(r"\.(skip|only|fixme|todo)\(|\b(xit|xdescribe|xtest)\(")


def title_type(title):
    """(type, reason). Conventional-commit type of the PR title, or a reason it needs consent."""
    match = re.match(r'^(Revert) "|^([a-z]+)(\([^)]*\))?(!)?:\s*\S', title)
    if not match:
        return None, "标题没有写改动类型（如 fix: / refactor: / style: / feat:）"
    kind = (match.group(1) or match.group(2)).lower()
    return kind, "标题标了不兼容改动（!）" if match.group(4) else None if kind in TYPES else f"类型 {kind} 要有人点头"


def changed_lines(patch):
    """(added, removed) lines of a unified diff."""
    lines = (patch or "").splitlines()
    return [line[1:] for line in lines if line.startswith("+")], [line[1:] for line in lines if line.startswith("-")]


def classify(title, files, changed_files=None):
    """{'needs': 0|PRODUCT|OWNER_HIMSELF, 'category': str|None, 'reasons': [...], 'blocking': bool, 'clearable': bool}.

    files: the PR files API entries (filename, status, patch, previous_filename); changed_files: the PR's own count, for
    when that API stopped short. blocking marks fewer or skipped tests: shown as a failure rather than a wait. clearable:
    a reader who writes 不用点头 settles it.
    """
    reasons, blocking, himself = [], False, False
    count = max(len(files), changed_files or 0)
    if count >= LARGE_PR:
        reasons.append(f"一次改了 {count} 个文件（{LARGE_PR} 个及以上）")
    kind, why = title_type(title)
    if why:
        reasons.append(why)

    tests_added = False
    for entry in files:
        paths = [entry.get("filename", "")] + ([entry["previous_filename"]] if entry.get("previous_filename") else [])
        name = paths[0]
        is_test = bool(TEST_FILE.search(name))
        for path in paths:
            reasons += [f"{reason}：{path}" for pattern, reason, tests_too in RED_PATHS
                        if (tests_too or not is_test) and re.search(pattern, path)]
        patch = entry.get("patch")
        if patch is None and entry.get("status") != "removed" and not is_test:
            reasons.append(f"看不到逐行改动（文件太大或是二进制）：{name}")
            continue
        added, removed = changed_lines(patch)
        if is_test:
            cases = [sum(bool(TEST_CASE.search(text)) for text in side) for side in (removed, added)]
            weaker = ("删了测试文件" if entry.get("status") == "removed" else "测试用例变少了" if cases[0] > cases[1] else
                      "跳过或只跑部分测试" if any(WEAKENED.search(text) for text in added) else None)
            if weaker:
                reasons.append(f"{weaker}：{name}")
                blocking = True
            tests_added = tests_added or bool(added)
            continue
        reasons += [f"{reason}：{name}" for pattern, reason in RED_LINES
                    if not (reason in RAISED_REASONS and ONLY_SHOWS.search(name))
                    and any(re.search(pattern, text) for text in added + removed)]
        if name == APPROVALS and any(re.match(r"\s*[^#\s]", text) for text in added):
            himself = True
        if name == REGISTRY and any(re.search(r"""defaultRollout:\s*["']all["']""", text) for text in added):
            reasons.append("把功能打开给所有人")
            himself = True

    if kind == "fix" and not tests_added:
        reasons.append("问题修复没有带测试")
    if kind in ("feat", "revert"):   # an exact revert is let off in main()
        reasons.append(TYPES[kind])
    reasons = list(dict.fromkeys(reasons))
    group = lambda reason: reason.split("：")[0]
    older = [reason for reason in reasons if group(reason) not in RAISED_REASONS]
    clearable = bool(reasons) and (not older or (tests_added and kind in REVIEWABLE_KINDS
                                                 and all(group(reason) in REVIEWABLE_REASONS for reason in older)))
    return {"needs": OWNER_HIMSELF if himself else PRODUCT if reasons else 0, "category": TYPES.get(kind),
            "reasons": reasons, "blocking": blocking, "clearable": clearable}


def needs_second_reader(files):
    """An agent that did not write the change reads it and says so in a REVIEW_LINE (the owner, 2026-12-22). No list of
    risky paths keeps up with what an ordinary file may do. Reverts too: they are read while their checks run."""
    paths = [path for entry in files for path in (entry.get("filename"), entry.get("previous_filename")) if path]
    return any(not ONLY_WORDS_OR_TESTS.search(path) for path in paths)


def written(comment):
    return comment.get("updated_at") or comment.get("created_at") or ""


def author(comment):
    user = comment.get("user") or {}
    return user.get("login"), user.get("type")


def statements(comments):
    """[(when, sha, says, who)] of the REVIEW_LINEs. Only from the owner's account, as which the Claude sessions write: the
    repository is public, and what Codex says is advice (the owner, 2026-12-24). When it was last written, so an edited
    comment counts as new; to the minute, as consent lines are."""
    return [(written(comment)[:16], match.group("sha"), match.group("says"), match.group("who").strip())
            for comment in comments if author(comment) == (OWNER, "User")
            for match in REVIEW_LINE.finditer(comment.get("body") or "")]


def consents(body):
    """[(PRODUCT or OWNER_HIMSELF, when, sha)] of the well-formed CONSENT_LINEs. The channel must be one of CHANNELS, with
    nothing about 产品负责人 in it (a slip would pass for the owner's own); 飞书 consent must point at its finsim-feedback
    issue; a time still to come (Beijing time written as UTC) does not count."""
    found, now = [], datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M")
    for match in CONSENT_LINE.finditer(body or ""):
        channel, ref, when = match.group("channel"), match.group("ref"), f"{match.group('day')}T{match.group('time')}"
        if channel.startswith(CHANNELS) and "产品" not in channel and when <= now and (
                FEISHU_REF.match(ref) if ref else not channel.startswith("飞书")):
            found.append((PRODUCT if match.group("product") else OWNER_HIMSELF, when, match.group("sha")))
    return found


def settle(result, said, asked_by_label, body, holds):
    """(result, missing): what the PR needs once readers and labels are counted, and whose consent is still missing.
    holds(sha): that version is head, or head only caught up with main since then."""
    result = dict(result, reasons=list(result["reasons"]))
    objections = [(when, SAYS[says], who) for when, _, says, who in said if SAYS[says]]
    if result["clearable"] and not objections and any(holds(sha) for _, sha, _, _ in said):
        result.update(needs=0, cleared=result["reasons"], reasons=[])
    if asked_by_label:
        result["reasons"] += asked_by_label
        result["needs"] = max(result["needs"], PRODUCT)
    for _, level, who in objections:
        result["reasons"].insert(0, f"独立审查（{who}）说{'要负责人本人同意' if level == OWNER_HIMSELF else '要产品负责人同意'}")
        result["needs"] = max(result["needs"], level)
    # Given after every line that asks for it; the owner's own only has to come after those that ask for him.
    given = {level for level, when, sha in consents(body)
             if holds(sha) and all(when >= asked for asked, wanted, _ in objections if wanted >= level)}
    return result, [level for level in (PRODUCT, OWNER_HIMSELF) if level <= result["needs"] and level not in given]


def codex_state(comments):
    """The latest code_review state Codex wrote in its summary comment, or None."""
    state = None
    for comment in sorted(comments, key=written):
        match = re.search(re.escape(STATE_MARK) + r"\s*(\{.*?\})\s*-->", comment.get("body") or "", re.S)
        if match and author(comment) == (CODEX, "Bot"):
            try:
                state = json.loads(match.group(1)).get("code_review") or {}
            except ValueError:
                continue
    return state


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


def verdict(result, missing, covered, why_not, second_reader):
    """(state, description) for the merge-gate commit status."""
    if missing:
        who, also = "产品负责人" if PRODUCT in missing else "负责人本人", "，还要负责人本人同意" if len(missing) == 2 else ""
        return ("failure" if result["blocking"] else "pending"), f"等{who}同意这一版{also}：{result['reasons'][0]}"
    if not covered:
        return "pending", why_not
    if not second_reader:
        return "pending", "等没写它的 Agent 审过这一版，在评论里写「独立审查：…」那一行（格式见 AGENTS.md「十二」）"
    if result["needs"]:
        who = "产品负责人和负责人本人都" if result["needs"] == OWNER_HIMSELF else "产品负责人"
        return "success", f"{who}已同意这一版，Codex 已审到；不自动合并，由 Agent 带 sha 手动合并"
    return "success", f"查过就合（{result['category']}），Codex 已审到这一版"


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


def disable_auto_merge(node_id):
    query = "query=mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){clientMutationId}}"
    return run("gh", "api", "graphql", "-f", query, "-f", f"id={node_id}", check=False).returncode == 0


def caught_up_with_main(reviewed, head):
    """True only when head's files are exactly the reviewed commit merged with the main commit head
    contains (what update-branch or a clean rebase produces), so head carries no unreviewed edit. Files of a three-way
    merge rather than diff text: patch ids ignore where an edit sits, and raw diffs change whenever main moves a line."""
    if run("git", "cat-file", "-e", f"{reviewed}^{{commit}}", check=False).returncode != 0:
        run("git", "fetch", "--quiet", "--no-tags", "origin", reviewed, check=False)
    base = run("git", "merge-base", "origin/main", head, check=False).stdout.strip()
    return bool(base) and makes(head, base, reviewed)


def makes(head, *merge):
    """head has exactly the files that this three-way merge gives, without a conflict."""
    merged = run("git", "merge-tree", "--write-tree", *merge, check=False)
    tree = run("git", "rev-parse", f"{head}^{{tree}}", check=False).stdout.split()
    return merged.returncode == 0 and bool(tree) and merged.stdout.split()[:1] == tree


def is_exact_revert(title, head):
    """head's files are exactly what main would be without one commit of its own, the one named in 'Revert "…"' (GitHub
    leaves out the number that the squash merge put behind its title)."""
    plain = lambda text: re.sub(r" \(#\d+\)$", "", text)
    named = re.match(r'^Revert "(?!Revert ")(.+)"$', plain(title))
    base = run("git", "merge-base", "origin/main", head, check=False).stdout.strip()
    log = run("git", "log", "--format=%H %s", "-n", "300", base, check=False).stdout.splitlines() if named and base else []
    commits = [line.split(" ", 1)[0] for line in log if plain(line.split(" ", 1)[-1]) == plain(named.group(1))]
    return any(makes(head, f"--merge-base={commit}", base, f"{commit}^") for commit in commits)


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
    title, head = pr.get("title", ""), pr["head"]["sha"]
    files = gh_pages(f"repos/{repo}/pulls/{number}/files")
    comments = gh_pages(f"repos/{repo}/issues/{number}/comments")
    timeline = gh_pages(f"repos/{repo}/issues/{number}/timeline")
    run("git", "fetch", "--quiet", "--no-tags", "origin", f"+refs/pull/{number}/head:refs/remotes/pr/{number}", check=False)
    holds = lambda sha: sha == head or caught_up_with_main(sha, head)

    result = classify(title, files, pr.get("changed_files"))
    if result["reasons"] and not any(reason.split("：")[0] in REVERT_ASKS for reason in result["reasons"]) and is_exact_revert(title, head):
        result = dict(result, needs=0, reasons=[], blocking=False, clearable=False)
    # Labels only ever ask: taking one off again does not take the question back.
    labels = {label["name"] for label in pr.get("labels", [])}
    asked = labels | {(item.get("label") or {}).get("name") for item in timeline if item.get("event") == "labeled"}
    said = statements(comments)
    ours = (pr["head"].get("repo") or {}).get("full_name") == repo   # a stranger can write anything in his own PR's body
    result, missing = settle(result, said, [why for name, why in ASKING_LABELS.items() if name in asked], pr.get("body") if ours else "", holds)
    covered, why_not = review_status(codex_state(comments), head, caught_up_with_main)
    read = any(holds(sha) for _, sha, _, _ in said) or not needs_second_reader(files)
    state, description = verdict(result, missing, covered, why_not, read)
    base = pr["base"]["ref"]
    if state == "success" and base != "main":
        # The status sits on the commit, not on the PR: judged against another branch, it would also open main.
        state, description = "pending", f"这个 PR 要合到 {base}，不是 main；改成合到 main 后重判"
    if pr.get("draft") and state == "success":
        description = "草稿：" + description

    # merge-gate is no required check, so GitHub would merge without it: auto-merge stays on only once a PR that needs no
    # consent has everything. Off before the status is written.
    turned_off = None
    if pr.get("auto_merge") and (result["needs"] or state != "success"):
        turned_off = args.dry_run or disable_auto_merge(pr["node_id"])
        if not turned_off and state == "success":
            state, description = "pending", "要点头的 PR 没能关掉自动合并，先不放行"
    if not args.dry_run:
        run("gh", "api", "-X", "POST", f"repos/{repo}/statuses/{head}", "-f", f"state={state}", "-f", f"context={CONTEXT}",
            "-f", f"description={description[:140]}", "-f", f"target_url={args.target_url}")
        if missing and WAITS_LABEL not in labels:
            run("gh", "api", "-X", "POST", f"repos/{repo}/issues/{number}/labels", "-f", f"labels[]={WAITS_LABEL}", check=False)
        elif not missing and WAITS_LABEL in labels:
            run("gh", "api", "-X", "DELETE", f"repos/{repo}/issues/{number}/labels/{WAITS_LABEL}", check=False)

    print(f"## merge-gate PR #{number} @ {head[:7]}\n")
    print(f"- 结果：{state}，{description}")
    for reason in result["reasons"]:
        print(f"  - {reason}")
    if result.get("cleared"):
        print("  - 查的人写明不用点头：" + "；".join(result["cleared"]))
    if turned_off is not None:
        print("- 自动合并：" + ("已关掉" if turned_off else "没能关掉"))


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        print(f"merge-gate 出错：{' '.join(error.cmd[:3])} → {error.returncode}\n{error.stderr}", file=sys.stderr)
        sys.exit(1)

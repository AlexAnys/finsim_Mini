#!/usr/bin/env python3
"""merge-gate: may this PR merge without the owner? (tier-1 auto-merge trial, owner approved 2026-12-16)

Tier 1 merges on its own once Codex, a separate account, has reviewed the final change and the
required quality + staging-deploy checks pass: bug fixes with tests, refactors, interface polish and
new features that stay off by default (plus test-only changes, docs and reverts). Tier 2 waits for the
owner's approval recorded by an agent (owner-approved). Tier 3 needs the owner's consent to that version and
never merges on its own: changes to who may merge or what ships on its own, and to live grading criteria or
how grades are published. Only the gate's own decision files are tier 3 by path; the reviewer adds the tier-3
label for the rest, since paths cannot tell loosening from tightening. Tier labels only ever raise the tier.
Consent is a "合并许可：… 版本 <sha>" line in the PR body or the owner's own tier-3-owner-ok label, and it
carries over when the branch only catches up with main (caught_up_with_main), not after a content push.

The rules here are deliberately simple path and line checks that err towards tier 2. What they
cannot see (product direction, a behaviour change hidden in an ordinary file) is left to the
reviewer, whose rules are in AGENTS.md "Code Review Rules". The workflow runs this file from main
and only reads the PR through the API, so a PR cannot change how it is judged.
"""
import argparse
import base64
import datetime
import json
import re
import subprocess
import sys
import urllib.parse

CONTEXT = "merge-gate"
CODEX = "chatgpt-codex-connector[bot]"
STATE_MARK = "codex-review-state:v1"
TIER_LABELS = {1: "tier-1", 2: "tier-2", 3: "tier-3"}
OWNER_APPROVED = "owner-approved"   # added only after the owner's explicit approval, quoted in the PR body
NEEDS_OWNER = "needs-owner"         # any agent or reviewer can push a PR to tier 2
# Tier 3 consent, either way names a version; it still holds when head only caught up with main since then.
# 1. The owner adds this label himself on github.com or the mobile app (no performed_via_github_app; the Claude
#    app's adds carry "claude"); the version is the head at that time. Agents never add it. A local CLI on the
#    owner's token is not told apart.
# 2. The agent that got his consent in another channel records CONSENT_LINE in the PR body. GitHub cannot tell
#    who wrote it: this rests on agents recording honestly (AGENTS.md「十一」).
OWNER_TIER3 = "tier-3-owner-ok"
CHANNELS = ("Claude Code", "Claude Duet", "飞书", "GitHub")
FEISHU_REF = re.compile(r"^finsim-feedback#\d+$")   # 飞书 consent is first recorded on that private issue
CONSENT_LINE = re.compile(r"^[ \t]*合并许可：\s*\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?\s*(?:UTC|Z)\s*在\s*(?P<channel>[^，,\n]+?)"
                          r"\s*同意(?:[，,]\s*见\s*(?P<ref>[^，,\s]+))?[，,]\s*版本\s*(?P<sha>[0-9a-f]{40})\s*$", re.M)
# What the owner agreed to for tier 2, with the day he did: "合并许可：负责人 2026-12-22 15:44 UTC 在 Claude Duet 同意…".
# The words alone ("合并许可：还没有") are not a record.
DATED_PERMISSION = re.compile(r"^[ \t>*-]*合并许可[*]*[:：][^\n]*?20\d\d-\d\d-\d\d", re.M)
OWNER = "AlexAnys"
GATE_BOT = "github-actions[bot]"    # the gate's own tier labels never raise the tier
LARGE_PR = 100
CI_WORKFLOW = ".github/workflows/ci.yml"
CLOSE_CALL = 300   # seconds: a label this close before a push's CI run cannot be tied to one version
TEACHER_FEEDBACK = "teacher-feedback"
CATALOG = "lib/features/catalog.ts"
REGISTRY = "lib/features/registry.ts"

# Files that decide whether and when this gate runs, and how it judges: the only tier 3 by path. Such a PR never
# merges on its own: the relay that re-judges label changes runs in the PR's own context, so the merging agent
# dispatches the gate and merges by hand right after the owner consents.
GATE_SELF = r"^\.github/(workflows/merge-gate[\w.-]*\.ya?ml|scripts/merge_gate\.py)$"

TYPES = {
    "fix": "带测试的问题修复", "refactor": "重构", "perf": "重构", "style": "界面打磨", "ui": "界面打磨",
    "feat": "默认关闭的新功能", "test": "补测试", "docs": "说明文字", "revert": "撤回",
}

# Reasons of the rows added on 2026-12-22, which only ever raise a tier: grade and permission code under names the older
# rows do not see (every API file is called route.ts, most checks are not called assert…Access). The line rows leave out
# documents and screens, where the words only label something; of the .tsx files only the layouts check who may enter.
# GradeCoverageTests in tests/test_merge_gate.py reads the app code for files and helpers these rows miss.
GRADE_SURFACE = "碰到成绩相关的接口、服务或统计"
VISIBILITY = "改了权限判断或可见范围"
RAISED_REASONS = {GRADE_SURFACE, VISIBILITY}
ONLY_SHOWS = re.compile(r"\.md$|(?<!/layout)\.tsx$")

# (pattern on the path, reason, also for test files, tier). Old paths of renamed files are checked too.
# Everything but the gate's own files is tier 2 here: the reviewer raises loosened merge rules or changed live
# grading to tier 3 with the tier-3 label.
RED_PATHS = [
    (GATE_SELF, "改了门禁自己的判定文件", True, 3),
    (r"^\.github/|(^|/)AGENTS\.md$|^CLAUDE\.md$|^agent_docs/validation-routing\.md$", "改了门禁规则", True, 2),
    (r"^\.claude/|^\.harness/|^\.codex/|^agent_docs/deployment\.md$", "改了 Agent 规则或部署说明", True, 2),
    (r"(^|/)Dockerfile|^\.dockerignore$|^docker-compose|^scripts/ops/", "改了部署或服务器脚本", True, 2),
    (r"^package(-lock)?\.json$|^next\.config\.|^tsconfig\.json$|^(vitest|playwright|eslint|postcss)[\w.-]*\.config\.|^tests/e2e/infra/",
     "改了依赖、构建或测试配置", True, 2),
    (r"^prisma/|\.sql$", "改了数据库或数据迁移", True, 2),
    # Importing a class list creates accounts and sets their first passwords.
    (r"^lib/auth/|^app/api/auth/|^app/\(auth\)/|^app/api/users/|^middleware\.ts$|^lib/services/roster", "碰到登录、账号或权限", False, 2),
    (r"(access|permission|guard)[^/]*$", "碰到权限或数据范围", False, 2),
    (r"(password|session|secret)[^/]*$", "碰到登录、账号或权限", False, 2),
    (r"^lib/services/(grading|ai-grade-validation|release|submission|quiz-attempt|quiz-adaptive)\b",
     "碰到评分、提交或成绩公布", False, 2),
    (r"^lib/(metrics|student-card|simulation)/|(grading|grade|score|rubric|evaluat)[^/]*$", "碰到评分或成绩口径", False, 2),
    # API folders by folder name; what is graded and by which points, answers and criteria; grading jobs; statistics.
    (r"^app/api/(submissions|async-jobs|tasks|ai/chat|ai/evaluate)/|^app/api/lms/(task-instances|quiz-questions|dashboard)/"
     r"|^app/api/.*/adaptive-quiz/|^(app/api|lib)/(.*/)?[^/]*(grade|grading|release|score)[^/]*/|^lib/learning/"
     r"|^lib/validators/(submission|task)|^lib/utils/(quiz-question-payload|task-)"
     r"|^lib/services/(task\.service|task-instance|task-version|question-bank|import-job|document-ingestion|async-job"
     r"|dashboard|analytics|insight|scope-|weekly-insight|instance-objective-stats|stats-)", GRADE_SURFACE, False, 2),
    # student-task-view strips answers before students see a task; feature-flag decides who gets a feature.
    (r"^lib/utils/student-task-view|^lib/services/feature-flag", VISIBILITY, False, 2),
    # The register form's schema says which roles may sign up; proxy.ts is what Next now calls middleware.ts.
    (r"^lib/validators/auth|^proxy\.ts$", "碰到登录、账号或权限", False, 2),
    (r"^lib/ai/|^lib/services/ai[-.]|^\.env", "碰到 AI 调用或配置（花钱）", True, 2),
    (r"^app/api/cron/|^lib/features/entries\.ts$", "碰到定时任务或入口生成（主流程）", False, 2),
]

# (pattern on an added or removed line of a non-test file, reason, tier)
RED_LINES = [
    (r"\b(requireRole|requireAuth|assert\w*Access|canAccess\w*)\(", "改了权限检查", 2),
    # Any assertX(), the helpers that narrow a query to one person's rows or strip what students may not see, and the
    # same checks and filters written inline.
    (r"\b(assert[A-Z]\w*|isAuthorized\w*|isStudentIn\w*|getSession|getCourseActorRole|studentTaskView|strip\w*ForStudent"
     r"|(teacher|student|managed|course|unreleased)\w*(Scope|Filter|Where))\("
     r"|\bFORBIDDEN\b|\b(user|viewer)\??\.role\s*[!=]==?|\b(createdBy|creatorId|ownerId|teacherId|studentId)\s*[!=]==?"
     r"|\bfilters\.(classId|teacherId|createdBy|studentId|userId|status)\s*=[^=]|\bsome:\s*\{\s*(classId|teacherId)\b"
     r"|\bwhere\b.*\b(createdBy|creatorId|ownerId|teacherId|studentId|classId|userId)\b|\banonymous\s*\?[^:.]", VISIBILITY, 2),
    # When a grade is published or held back, and any read or write of the rows that hold work and grades.
    (r"\b(releasedAt|releaseSuppressedAt|autoReleaseAt|releaseMode|reviewReason)\b|\bsubmissions\s*:\s*\{"
     r"|\b(submission|simulationSubmission|quizSubmission|subjectiveSubmission|quizAttempt)"
     r"\.(find|count|aggregate|groupBy|create|update|upsert)\w*\(", GRADE_SURFACE, 2),
    (r"\bpasswordHash\b", "碰到登录、账号或权限", 2),
    (r"\b(prisma|tx)\.\w+\.(delete|deleteMany|updateMany)\(|^\s*\.((deleteMany|updateMany)\(|delete\(\s*(\{|$))|\$executeRaw|\$queryRawUnsafe|\bTRUNCATE\b|\bDROP\s+TABLE\b",
     "删改已有数据", 2),
    (r"\b(aiGenerateText|aiGenerateJSON|chatReply|chatReplyStream|evaluateSimulation|generateText|generateObject|streamText)\(",
     "新增或改动 AI 调用（花钱）", 2),
]

# Tier 2 only because a fix touches grading or permissions (owner 2026-12-19, "先合并再放开"): 修补、收紧和统计
# 汇总 with tests become tier 1 once an independent reviewer (Codex, or a Claude session that did not write it)
# states for this version why it is neither tier-3 class: who may merge or what ships on its own; live grading
# criteria or how grades are published. Account security, deleting data, migrations, spending, the main flow,
# the gate and deploy stay tier 2. Every reason of the PR must be one of these. RAISED_REASONS can be cleared the same
# way. A PR of any kind held back by them alone was tier 1 before those rows, so a review is enough for it too; next to a
# reason that already waited for the owner they change nothing.
REVIEWABLE_REASONS = {"碰到评分、提交或成绩公布", "碰到评分或成绩口径", "改了权限检查", "碰到权限或数据范围"}
REVIEWABLE_KINDS = {"fix", "refactor", "perf", "test"}
STATS_TITLE = re.compile(r"^feat\((usage|metrics|stats)\):")   # 统计汇总: its feature need not sit behind a flag
NOT_OFF_BY_DEFAULT = "新功能看不出默认关闭（没有新开关，也没有按开关判断）"
# What an independent reviewer writes about a version, either way having read it: nothing in it needs the owner beyond
# what the tiers say ("不属于第三档"), or it does ("要负责人同意": it widens access, adds spending …), which means tier 2.
CLEARED, FOR_OWNER = "不属于第三档", "要负责人同意"
REVIEW_LINE = re.compile(r"^[ \t]*独立审查[:：]\s*(?P<who>[^，,\n<>]{2,40}?)\s*[，,]\s*版本\s*(?P<sha>[0-9a-f]{40})\s*[，,]"
                         rf"\s*(?P<says>{CLEARED}|{FOR_OWNER})\s*[，,]\s*理由[:：]\s*(?P<why>[^\s<][^\n]{{9,}})$", re.M)
# Descriptions for people, and tests: only these need no second reader. Not the files that tell agents what to do. Kept
# here, not shared with change_policy.py: a PR that edits that file must not change how the gate judges.
ONLY_WORDS_OR_TESTS = re.compile(r"^(?!(.*/)?(AGENTS|CLAUDE|SKILL)\.md$|agent_docs/(deployment|validation-routing)\.md$)"
                                 r"(README\.md$|(docs|agent_docs)/.*\.md$|tests/|.*\.(test|spec)\.[jt]sx?$)")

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


def off_by_default(registry_text):
    """Flag keys in the PR's registry that stay off until the admin opens them (no defaultRollout "all").
    Unknown keys, or no registry text at all, count as not off."""
    keys, current = set(), None
    for line in (registry_text or "").splitlines():
        match = re.search(r'\bkey:\s*"([\w-]+)"', line)
        if match:
            current = match.group(1)
            keys.add(current)
        elif current and re.search(r"""defaultRollout:\s*["']all["']""", line):
            keys.discard(current)
    return keys


def catalog_reasons(patch, catalog_text, off_flags):
    """(reasons, flagged). Entries may only be added inside a feature whose flag is off by default
    (flagged=True then); entries and flags are never removed."""
    added, removed = changed_lines(patch)
    reasons, flagged = [], False
    if any(re.search(r"\bplace:|\bflag:", text) for _, text in removed):
        reasons.append("拿掉或改了功能入口、开关")
    blocks = catalog_blocks(catalog_text or "")
    for line_no, text in added:
        if not re.search(r"\bplace:", text):
            continue
        block = next((b for b in blocks if b[0] <= line_no <= b[1]), None)
        flag = re.search(r'\bflag:\s*"([\w-]+)"', block[2]) if block else None
        if not flag or flag.group(1) not in off_flags:
            reasons.append("给没有默认关闭开关的功能加了入口")
            break
        flagged = True
    return reasons, flagged


def classify(title, labels, files, catalog_text=None, registry_text=None, changed_files=None):
    """{'tier': 1|2|3, 'category': str|None, 'reasons': [...], 'blocking': bool, 'gate_self': bool}.

    files: the PR files API entries (filename, status, patch, previous_filename); catalog_text and
    registry_text: those two files at the PR head. A feature only counts as off by default when the
    flag it uses is off by default in registry_text.
    blocking marks fewer or skipped tests: shown as a failure rather than a wait. changed_files: the PR's own
    file count, used when the files API stopped short. The tier is the highest tier of any reason.
    """
    reasons, blocking, top = [], False, 1
    if max(len(files), changed_files or 0) >= LARGE_PR:
        reasons.append(f"一次改了 {max(len(files), changed_files or 0)} 个文件（{LARGE_PR} 个及以上）")
        top = 2
    kind, why = title_type(title)
    if why:
        reasons.append(why)
    if TEACHER_FEEDBACK in labels:
        reasons.append("老师网页反馈触发的改动，上线前先报告负责人")
    if NEEDS_OWNER in labels:
        reasons.append("有人标了「要负责人看」")

    tests_added = False
    flag_evidence = False
    gate_self = False
    off_flags = off_by_default(registry_text)
    for entry in files:
        paths = [entry.get("filename", "")] + ([entry["previous_filename"]] if entry.get("previous_filename") else [])
        name = paths[0]
        is_test = bool(TEST_FILE.search(name))
        gate_self = gate_self or any(re.search(GATE_SELF, path) for path in paths)
        for path in paths:
            for pattern, reason, tests_too, level in RED_PATHS:
                if (tests_too or not is_test) and re.search(pattern, path):
                    reasons.append(f"{reason}：{path}")
                    top = max(top, level)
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
        for pattern, reason, level in RED_LINES:
            if reason in RAISED_REASONS and ONLY_SHOWS.search(name):
                continue
            if any(re.search(pattern, t) for _, t in added + removed):
                reasons.append(f"{reason}：{name}")
                top = max(top, level)
        if name == REGISTRY:
            if any(re.search(r"""defaultRollout:\s*["']all["']""", t) for _, t in added):
                reasons.append("新功能默认对所有人打开")
            if any(m and m.group(1) in off_flags for m in (re.search(r'\bkey:\s*"([\w-]+)"', t) for _, t in added)):
                flag_evidence = True
        if name == CATALOG:
            found, flagged = catalog_reasons(patch, catalog_text, off_flags)
            reasons.extend(found)
            if flagged or any(m and m.group(1) in off_flags for m in (re.search(r'\bflag:\s*"([\w-]+)"', t) for _, t in added)):
                flag_evidence = True
        for _, text in added:
            for key in re.findall(r'isFeatureEnabled\(\s*["\']([\w-]+)["\']', text):
                if key in off_flags:
                    flag_evidence = True

    if kind == "fix" and not tests_added:
        reasons.append("问题修复没有带测试")
    if kind == "feat" and not flag_evidence:
        reasons.append(NOT_OFF_BY_DEFAULT)
    reasons = list(dict.fromkeys(reasons))
    tier = max(top, 2) if reasons else 1
    stats = bool(STATS_TITLE.match(title))
    raised = [r for r in reasons if r.split("：")[0] in RAISED_REASONS]
    older = [r for r in reasons if r not in raised]
    soft = [r for r in older if r.split("：")[0] in REVIEWABLE_REASONS or (stats and r == NOT_OFF_BY_DEFAULT)]
    reviewable = (tier == 2 and not blocking and tests_added and (kind in REVIEWABLE_KINDS or stats)
                  and any(r.split("：")[0] in REVIEWABLE_REASONS for r in older) and len(soft) == len(older))
    reviewable = reviewable or bool(raised and not older)
    return {"tier": tier, "category": "统计汇总" if stats else TYPES.get(kind), "reasons": reasons, "blocking": blocking,
            "gate_self": gate_self, "reviewable": reviewable}


def review_statement(comments, head, same_change):
    """(who, says) of the latest REVIEW_LINE for this version, or (None, None). Written by an independent reviewer in a
    PR comment, by Codex or by the owner's account (the other Claude sessions write as him; anyone else's comments are
    ignored, since the repository is public):
    独立审查：Codex，版本 <40-char sha>，不属于第三档，理由：只修 … 的边界，没改合并规则、线上成绩口径或公布方式
    It holds when the version is head or head only caught up with main since then. Latest by when it was last written: an
    older comment edited into an objection counts as one."""
    for comment in reversed(sorted(comments, key=lambda comment: comment.get("updated_at") or comment.get("created_at") or "")):
        user = comment.get("user") or {}
        if not ((user.get("login") == CODEX and user.get("type") == "Bot") or (user.get("login") == OWNER and user.get("type") == "User")):
            continue
        for match in reversed(list(REVIEW_LINE.finditer(comment.get("body") or ""))):
            if match.group("sha") == head or same_change(match.group("sha"), head):
                return match.group("who").strip(), match.group("says")
    return None, None


def approved_before_the_objection(comments, timeline, head, same_change):
    """The owner's approval was recorded before a reader said this version needs him, so it does not answer that. An agent
    takes the label off and adds it again once he has."""
    said = max((comment.get("updated_at") or comment.get("created_at") or "" for comment in comments
                if review_statement([comment], head, same_change)[1] == FOR_OWNER), default="")
    added = max((item.get("created_at") or "" for item in timeline
                 if item.get("event") == "labeled" and (item.get("label") or {}).get("name") == OWNER_APPROVED), default="")
    return added < said


def needs_second_reader(files):
    """An agent that did not write the change reads it and says so in a REVIEW_LINE (owner, 2026-12-22: 改的那个 agent 和
    review 的 agent 要相互独立). No list of risky paths keeps up with what an ordinary file may do. Reverts too: they are
    read while their checks run."""
    paths = [path for entry in files for path in (entry.get("filename"), entry.get("previous_filename")) if path]
    return any(not ONLY_WORDS_OR_TESTS.search(path) for path in paths)


def clear_for_tier1(result, who):
    """The result after an independent reviewer's clearance: tier 1, its reasons kept for the record."""
    return dict(result, tier=1, reasons=[], cleared=(who, list(result["reasons"])))


def apply_tier_labels(result, labels, timeline):
    """Tier labels and needs-owner only raise the tier: anyone but the gate who ever added one keeps the PR at
    least at that tier, even after the label is removed. A current tier label below the result is ignored and
    flagged (the gate then replaces it)."""
    tiers = {name: level for level, name in TIER_LABELS.items()} | {NEEDS_OWNER: 2}
    result, floor = dict(result, reasons=list(result["reasons"])), 1
    for item in timeline:
        name = (item.get("label") or {}).get("name")
        if item.get("event") == "labeled" and name in tiers and (item.get("actor") or {}).get("login") != GATE_BOT:
            if tiers[name] > result["tier"] and tiers[name] > floor:
                floor = tiers[name]
                reason = f"有人标了 {name}，按第{'一二三'[floor - 1]}档处理"
    if floor > result["tier"]:
        result["tier"] = floor
        result["reasons"].append(reason)
    added_by = {}
    for item in sorted(timeline, key=lambda item: item.get("created_at") or ""):
        if item.get("event") == "labeled":
            added_by[(item.get("label") or {}).get("name")] = (item.get("actor") or {}).get("login")
    for name in labels:
        if name in TIER_LABELS.values() and tiers[name] < result["tier"] and added_by.get(name) != GATE_BOT:
            result["reasons"].append(f"标签 {name} 低于判定档位，已忽略")
    return result


def head_at(runs, number, when):
    """The head this PR had at `when`: the commit of the latest CI run on this PR created by then (CI runs on
    opened, synchronize and reopened, so every head gets one). None when unknown. GitHub creates the runs, so
    their times cannot be backdated."""
    before = [item for item in runs if item.get("path") == CI_WORKFLOW and (item.get("created_at") or "") <= when
              and any(pr.get("number") == number for pr in item.get("pull_requests") or [])]
    return max(before, key=lambda item: item["created_at"], default={}).get("head_sha")


def seconds_between(earlier, later):
    parse = lambda text: datetime.datetime.fromisoformat(text.replace("Z", "+00:00"))
    return (parse(later) - parse(earlier)).total_seconds()


def label_consent(labels, timeline, runs, number):
    """(sha, why_not, bad). The version the owner consented to by adding OWNER_TIER3 himself (latest add, not
    through an app): the head at that time. bad: the label is not his, so the gate takes it off."""
    if OWNER_TIER3 not in labels:
        return None, None, False
    adds = [item for item in timeline if item.get("event") == "labeled" and (item.get("label") or {}).get("name") == OWNER_TIER3]
    last = max(adds, key=lambda item: item.get("created_at") or "", default={})
    actor = last.get("actor") or {}
    if actor.get("login") != OWNER or actor.get("type") != "User" or last.get("performed_via_github_app"):
        return None, f"{OWNER_TIER3} 不是负责人本人在网页或手机上加的，不算", True
    when = last.get("created_at") or ""
    sha = head_at(runs, number, when)
    # GitHub creates a push's CI run a little after the push. A label added in that gap would be read as
    # consent to the previous head, and a push right after the label looks the same, so a close call is
    # neither consent nor a reason to take his label off: he looks at the latest version and adds it again.
    later = [item for item in runs if item.get("path") == CI_WORKFLOW and (item.get("created_at") or "") > when
             and any(pr.get("number") == number for pr in item.get("pull_requests") or [])]
    first = min(later, key=lambda item: item["created_at"], default=None)
    if sha and first and first.get("head_sha") != sha and seconds_between(when, first["created_at"]) <= CLOSE_CALL:
        return None, f"加 {OWNER_TIER3} 时离一次推送太近，看不出同意的是哪一版：请负责人看过最新一版后摘掉再加一次", False
    return sha, (None if sha else f"看不出负责人加 {OWNER_TIER3} 时是哪一版"), False


def consent_lines(body):
    """Consented versions recorded in the PR body as well-formed CONSENT_LINEs, e.g.
    合并许可：2026-12-18 15:20 UTC 在飞书同意，见 finsim-feedback#12，版本 <40-char sha>
    The channel must be one of CHANNELS; 飞书 consent must point at its finsim-feedback issue."""
    shas = []
    for match in CONSENT_LINE.finditer(body or ""):
        channel, ref = match.group("channel"), match.group("ref")
        if not channel.startswith(CHANNELS) or (ref and not FEISHU_REF.match(ref)):
            continue
        if channel.startswith("飞书") and not ref:
            continue
        shas.append(match.group("sha"))
    return shas


def tier3_consent(head, body, label_sha, label_why, same_change):
    """(ok, why_not, label_stale). Consent holds when a consented version is head or head only caught up
    with main since then (same_change); a push that changed the PR's own content needs fresh consent."""
    shas = consent_lines(body) + ([label_sha] if label_sha else [])
    if any(sha == head or same_change(sha, head) for sha in shas):
        return True, None, False
    label_stale = bool(label_sha)
    if shas:
        return False, "负责人同意的那一版之后内容有改动，要负责人重新同意", label_stale
    if label_why:
        return False, label_why, False
    if "合并许可" in (body or ""):
        return False, "正文的合并许可不是对某一版的同意记录（格式见 AGENTS.md「十一」）", False
    return False, "等负责人同意（正文记「合并许可：… 版本 <sha>」或本人加 tier-3-owner-ok）", False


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


def owner_approved(labels, body):
    """Tier 2: the owner agreed (or asked for it himself), recorded with its date. Agents add the label for him.
    Like CONSENT_LINE this checks the form; that he said so rests on agents recording honestly."""
    return OWNER_APPROVED in labels and bool(DATED_PERMISSION.search(body or ""))


def verdict(result, labels, body, covered, why_not, owner_ok=False, consent_why=None, second_reader=True):
    """(state, description) for the merge-gate commit status. owner_ok: tier3_consent() for tier 3.
    second_reader: False when the change needs one (needs_second_reader) and nobody has stated this version is read."""
    approved = owner_approved(labels, body)
    if result["tier"] == 3 and not owner_ok:
        prefix = "第三档，不能自动合并" if result["blocking"] else f"第三档，{consent_why or '等负责人同意'}"
        return ("failure" if result["blocking"] else "pending"), f"{prefix}：{result['reasons'][0]}"
    if result["tier"] == 2 and not approved:
        if result["blocking"]:
            return "failure", f"第二档，不能自动合并：{result['reasons'][0]}"
        if OWNER_APPROVED in labels:
            return "pending", "有 owner-approved，但正文「合并许可：」那一行没有同意的日期（写成 2026-12-22 这样）；补上再重判，不用再问负责人"
        if result.get("reviewable"):
            return "pending", f"第二档，等负责人，或由独立审查者写明不属第三档后按第一档：{result['reasons'][0]}"
        return "pending", f"第二档，等负责人：{result['reasons'][0]}"
    if not covered:
        return "pending", why_not
    if not second_reader and result["tier"] < 3:
        return "pending", "等没写它的 Agent 审过这一版，并在评论里写「独立审查：…」那一行（格式见 AGENTS.md「十二」）；不用问负责人"
    if result["tier"] == 3:
        return "success", "第三档，负责人已同意这一版，Codex 已审到；不自动合并，由 Agent 带 sha 手动合并"
    if result.get("gate_self"):
        return "success", "负责人已同意，Codex 已审到这一版；改了门禁自身，不自动合并，由 Agent 重判后手动合并"
    if result["tier"] == 2:
        return "success", "负责人已同意，Codex 已审到这一版"
    if result.get("cleared"):
        return "success", f"第一档（{result['category']}，{result['cleared'][0]} 写明不属第三档），Codex 已审到这一版"
    return "success", f"第一档（{result['category']}），Codex 已审到这一版"


def keep_auto_merge(state, tier, approved, gate_required, gate_self=False):
    """Auto-merge stays on only when the gate itself would stop a premature merge. Never for tier 3 or a PR
    that changes the gate's own trigger files (GATE_SELF)."""
    if gate_self or tier == 3:
        return False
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


def fork_pr_number(event, repo, pages=None):
    """For a workflow_run of the relay on a fork's PR: the open PR whose head is that fork branch at
    that commit, or None. The fork's own relay cannot dispatch (its token is read-only), and the event
    carries no PR number for forks, so it is looked up here; every value comes from GitHub."""
    pages = pages or gh_pages
    run_info = event.get("workflow_run") or {}
    head_repo = run_info.get("head_repository") or {}
    owner = (head_repo.get("owner") or {}).get("login")
    branch, sha = run_info.get("head_branch"), run_info.get("head_sha")
    if not (owner and branch and sha) or head_repo.get("full_name") == repo:
        return None
    query = urllib.parse.urlencode({"state": "open", "head": f"{owner}:{branch}"})
    for pr in pages(f"repos/{repo}/pulls?{query}"):
        if (pr.get("head") or {}).get("sha") == sha:
            return pr["number"]
    return None


def disable_auto_merge(node_id):
    query = "query=mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){clientMutationId}}"
    return run("gh", "api", "graphql", "-f", query, "-f", f"id={node_id}", check=False).returncode == 0


def caught_up_with_main(reviewed, head):
    """True only when head's files are exactly the reviewed commit merged with the main commit head
    contains (what update-branch or a clean rebase produces), so head carries no unreviewed edit. Used for
    Codex's review and for the owner's tier-3 consent alike. Comparing the files of a three-way merge rather
    than diff text: patch ids ignore where an edit sits, and raw diffs change whenever main moves a line."""
    if run("git", "cat-file", "-e", f"{reviewed}^{{commit}}", check=False).returncode != 0:
        run("git", "fetch", "--quiet", "--no-tags", "origin", reviewed, check=False)
    base = run("git", "merge-base", "origin/main", head, check=False).stdout.strip()
    if not base:
        return False
    merged = run("git", "merge-tree", "--write-tree", base, reviewed, check=False)
    if merged.returncode != 0 or not merged.stdout.split():
        return False
    return merged.stdout.split()[0] == run("git", "rev-parse", f"{head}^{{tree}}", check=False).stdout.strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True)
    which = parser.add_mutually_exclusive_group(required=True)
    which.add_argument("--pr", type=int)
    which.add_argument("--find-fork-pr", metavar="EVENT_PATH", help="只输出 fork PR 的编号（workflow_run 事件），找不到就不输出")
    parser.add_argument("--target-url", default="")
    parser.add_argument("--dry-run", action="store_true", help="只打印判定，不写状态、标签，不关自动合并")
    args = parser.parse_args()
    if args.find_fork_pr:
        with open(args.find_fork_pr, encoding="utf-8") as handle:
            number = fork_pr_number(json.load(handle), args.repo)
        print(number or "")
        return
    repo, number = args.repo, args.pr

    pr = gh_json(f"repos/{repo}/pulls/{number}")
    if pr.get("state") != "open":
        print(f"PR #{number} 已关闭，不判定")
        return
    head = pr["head"]["sha"]
    labels = [label["name"] for label in pr.get("labels", [])]
    files = gh_pages(f"repos/{repo}/pulls/{number}/files")
    texts = {}
    for path in (CATALOG, REGISTRY):
        try:
            content = gh_json(f"repos/{repo}/contents/{path}?ref={head}").get("content", "")
            texts[path] = base64.b64decode(content).decode("utf-8", "replace")
        except subprocess.CalledProcessError:
            texts[path] = None
    result = classify(pr.get("title", ""), labels, files, texts[CATALOG], texts[REGISTRY], pr.get("changed_files"))
    comments = gh_pages(f"repos/{repo}/issues/{number}/comments")
    run("git", "fetch", "--quiet", "--no-tags", "origin", f"+refs/pull/{number}/head:refs/remotes/pr/{number}", check=False)
    who, says = review_statement(comments, head, caught_up_with_main)
    if result.get("reviewable") and says == CLEARED:
        result = clear_for_tier1(result, who)
    if says == FOR_OWNER and result["tier"] == 1:
        result = dict(result, tier=2, reasons=[f"独立审查（{who}）认为要负责人同意"])
    timeline = gh_pages(f"repos/{repo}/issues/{number}/timeline")
    if says == FOR_OWNER and approved_before_the_objection(comments, timeline, head, caught_up_with_main):
        labels = [name for name in labels if name != OWNER_APPROVED]
    result = apply_tier_labels(result, labels, timeline)

    owner_ok, consent_why, label_stale, label_bad = False, None, False, False
    if result["tier"] == 3 or OWNER_TIER3 in labels:
        branch = urllib.parse.quote(pr["head"].get("ref") or "", safe="")
        runs = gh_json(f"repos/{repo}/actions/workflows/ci.yml/runs?event=pull_request&branch={branch}&per_page=100"
                       ).get("workflow_runs", [])
        label_sha, label_why, label_bad = label_consent(labels, timeline, runs, number)
        owner_ok, consent_why, label_stale = tier3_consent(head, pr.get("body"), label_sha, label_why, caught_up_with_main)
    covered, why_not = review_status(codex_state(comments), head, caught_up_with_main)
    second_reader = says is not None or not needs_second_reader(files)
    state, description = verdict(result, labels, pr.get("body"), covered, why_not, owner_ok, consent_why, second_reader)
    base = pr["base"]["ref"]
    if state == "success" and base != "main":
        # The status sits on the commit, not on the PR: judged against another branch, it would also open main.
        state, description = "pending", f"这个 PR 要合到 {base}，不是 main；改成合到 main 后重判"
    if pr.get("draft") and state == "success":
        description = "草稿：" + description

    # Turn auto-merge off before publishing the status: GitHub merges as soon as the required checks pass,
    # so a success written first could merge a PR that must not merge on its own (tier 3, gate_self).
    protection = gh_json(f"repos/{repo}/branches/{pr['base']['ref']}").get("protection") or {}
    gate_required = CONTEXT in ((protection.get("required_status_checks") or {}).get("contexts") or [])
    approved = owner_approved(labels, pr.get("body"))
    never_auto = result.get("gate_self", False) or result["tier"] == 3   # never merges on its own
    auto_merge_off = pr.get("auto_merge") and not keep_auto_merge(state, result["tier"], approved, gate_required, never_auto)
    if auto_merge_off and not args.dry_run:
        turned_off = disable_auto_merge(pr["node_id"])
        auto_merge_off = "已关闭这个 PR 的自动合并" if turned_off else "没能关掉这个 PR 的自动合并"
        if not turned_off and state == "success" and never_auto:
            state, description = "pending", "不自动合并的 PR 没能关掉自动合并，先不放行"

    if not args.dry_run:
        run("gh", "api", "-X", "POST", f"repos/{repo}/statuses/{head}", "-f", f"state={state}", "-f", f"context={CONTEXT}",
            "-f", f"description={description[:140]}", "-f", f"target_url={args.target_url}")
        if never_auto and state == "success" and gh_json(f"repos/{repo}/pulls/{number}").get("auto_merge"):
            # Someone turned auto-merge on while this ran: turn it off again, or take the success back.
            if not disable_auto_merge(pr["node_id"]):
                run("gh", "api", "-X", "POST", f"repos/{repo}/statuses/{head}", "-f", "state=pending", "-f", f"context={CONTEXT}",
                    "-f", "description=不自动合并的 PR 没能关掉自动合并，先不放行", "-f", f"target_url={args.target_url}")
                state = "pending"
        tier_label = TIER_LABELS[result["tier"]]
        run("gh", "api", "-X", "POST", f"repos/{repo}/issues/{number}/labels", "-f", f"labels[]={tier_label}", check=False)
        stale = [name for name in TIER_LABELS.values() if name in labels and name != tier_label]
        if OWNER_TIER3 in labels and (label_bad or label_stale):
            stale.append(OWNER_TIER3)   # not the owner's own, or content changed since: he adds it again
        for name in stale:
            run("gh", "api", "-X", "DELETE", f"repos/{repo}/issues/{number}/labels/{name}", check=False)

    print(f"## merge-gate PR #{number} @ {head[:7]}\n")
    print(f"- 结果：{state}，{description}")
    print(f"- 档位：第{'一二三'[result['tier'] - 1]}档" + (f"（{result['category']}）" if result["category"] else ""))
    for reason in result["reasons"]:
        print(f"  - {reason}")
    if result.get("cleared"):
        print(f"  - 独立审查（{result['cleared'][0]}）写明不属第三档，按第一档：" + "；".join(result["cleared"][1]))
    note = f"；{auto_merge_off}" if isinstance(auto_merge_off, str) else ("；应关闭自动合并" if auto_merge_off else "")
    print(f"- merge-gate 是否已是必需检查：{'是' if gate_required else '否'}{note}")


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        print(f"merge-gate 出错：{' '.join(error.cmd[:3])} → {error.returncode}\n{error.stderr}", file=sys.stderr)
        sys.exit(1)

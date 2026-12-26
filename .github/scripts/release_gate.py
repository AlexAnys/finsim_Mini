#!/usr/bin/env python3
"""What production may deploy after a push to main.

reuse:   the merged tree is exactly a PR head whose latest quality and staging-deploy runs from GitHub
         Actions both succeeded. Only then has this content been through staging; anything else
         (admin merge, stale branch, direct push, skipped or later-failed staging) is unverified and
         production keeps the previous version unless the owner runs Deploy by hand and confirms.
forward: production never moves back to an older commit than the one it is already serving.
catch-up: a push that ships nothing itself (tests, docs), or the schedule, asks what production still
         misses. PR #118 was merged while GitHub returned 502, so no Deploy ever started; the next merge
         changed tests only and did not bring it along, and nobody was told. With --retry, asked for by an
         agent after a network or disk failure, a change already tried goes again, twice at most.
"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from urllib.request import urlopen

from change_policy import classify

REQUIRED = ("quality", "staging-deploy")
UNAVAILABLE = []  # GitHub questions this run got no answer to
GRACE_SECONDS = 15 * 60  # GitHub may start the Deploy of a merge late


def reuse_decision(merged_tree, head_tree, check_runs):
    """(verified, reasons). Only the latest GitHub Actions run of each required check counts."""
    reasons = []
    if not head_tree:
        reasons.append("没有找到对应的已合并 PR")
    elif merged_tree != head_tree:
        reasons.append("合并后的内容和 PR 最后一版不同")
    for name in REQUIRED:
        runs = [run for run in check_runs
                if run.get("name") == name and (run.get("app") or {}).get("slug") == "github-actions"]
        latest = max(runs, key=lambda run: run.get("id", 0), default=None)
        if latest is None:
            reasons.append(f"PR 最后一版没有 {name} 检查")
        elif latest.get("status") != "completed" or latest.get("conclusion") != "success":
            reasons.append(f"PR 最后一版的 {name} 最近一次结果是 {latest.get('conclusion') or latest.get('status')}")
    return not reasons, reasons


def moves_backwards(sha, deployed, is_ancestor):
    """True when production already serves a newer descendant of sha."""
    if not deployed or deployed == sha:
        return False
    return is_ancestor(sha, deployed)


def git_is_ancestor(older, newer):
    known = subprocess.run(["git", "cat-file", "-e", f"{newer}^{{commit}}"], capture_output=True).returncode == 0
    return known and subprocess.run(["git", "merge-base", "--is-ancestor", older, newer]).returncode == 0


def catch_up_decision(missed, age, running, tried, reasons):
    """(state, detail) for the newest change production misses.

    go: its merge never started a Deploy, nothing tried it since, and it passed on its PR. stuck: somebody has
    to look. A change whose Deploy did start is not repeated by itself: it may have been rolled back or cancelled.
    Only the newest change is judged; what is below it comes along, as it does when a merge starts its Deploy.
    """
    if running:
        return "wait", f"{missed} 正在上线或排队"
    if tried:
        return "stuck", f"{missed} 启动过上线，但正式站现在跑的是更早的版本：没成功、已自动退回、被取消，或缺检查证据；不自动重试"
    if age < GRACE_SECONDS:
        return "wait", f"{missed} 刚合并，GitHub 可能还没来得及启动上线"
    if reasons:
        return "stuck", f"{missed} 没有通过检查的证据：{'；'.join(reasons)}"
    return "go", f"{missed} 已通过 PR 上的 quality 与 staging-deploy，但还没上正式站，现在补上"


def gh(path, fallback):
    try:
        return json.loads(subprocess.run(["gh", "api", path], check=True, capture_output=True, text=True).stdout)
    except (subprocess.CalledProcessError, ValueError) as error:
        print(f"{path} unavailable: {error}", file=sys.stderr)
        if "HTTP 404" not in str(getattr(error, "stderr", "")):  # 404 is an answer: there is none
            UNAVAILABLE.append(path)
        return fallback


def deployed_sha(url):
    try:
        with urlopen(url.rstrip("/") + "/api/health/ready", timeout=10) as response:
            return json.load(response).get("data", {}).get("gitSha")
    except (OSError, ValueError) as error:
        print(f"production revision unavailable: {error}", file=sys.stderr)
        return None


def merged_pr(repo, sha):
    """The PR GitHub merged as sha. After the 502 on #118 GitHub listed no PR for the merge commit, although the
    PR itself names that commit; so the number in the title is followed, and only believed when the PR agrees."""
    pulls = gh(f"repos/{repo}/commits/{sha}/pulls", [])
    if not pulls:
        title = subprocess.run(["git", "log", "-1", "--format=%s", sha], capture_output=True, text=True).stdout
        number = re.search(r"\(#(\d+)\)$", title.strip())
        pr = gh(f"repos/{repo}/pulls/{number[1]}", {}) if number else {}
        pulls = [pr] if pr.get("merge_commit_sha") == sha else []
    return next((pr for pr in pulls if pr.get("merged_at")), None)


def evidence(repo, sha):
    """(merged PR or {}, reasons it does not prove that sha passed)."""
    pr = merged_pr(repo, sha) or {}
    head = pr.get("head", {}).get("sha")
    merged_tree = subprocess.run(["git", "rev-parse", f"{sha}^{{tree}}"], capture_output=True, text=True).stdout.strip()
    head_tree = gh(f"repos/{repo}/git/commits/{head}", {}).get("tree", {}).get("sha") if head else None
    runs = gh(f"repos/{repo}/commits/{head}/check-runs?filter=all&per_page=100", {}).get("check_runs", []) if head else []
    return pr, reuse_decision(merged_tree, head_tree, runs)[1]


def deploys(path, key):
    """GitHub's list of earlier tries. A missing list, or one cut off after a page, may hide a try: no answer."""
    answer = gh(f"{path}&per_page=100", {})
    if answer.get("total_count", 101) > 100:
        UNAVAILABLE.append(path)
    return answer.get(key, [])


def catch_up(repo, sha, deployed, retry=False):
    """(state, detail, number of the PR production misses or "")."""
    # Asked of GitHub: actions/checkout points origin/main back at this run's own commit when main has moved on.
    if gh(f"repos/{repo}/commits/main", {}).get("sha") != sha:  # merged meanwhile, or an old run started again
        return "wait", f"{sha} 不是 main 上最新的提交，或查不到，这次不判断", ""
    if not deployed or not git_is_ancestor(deployed, sha):
        return "wait", f"正式站当前是 {deployed or '未知'}，不是 {sha} 之前的版本，这次不判断", ""
    ahead = subprocess.run(["git", "log", "--first-parent", "--format=%H %ct", f"{deployed}..{sha}"],
                           check=True, capture_output=True, text=True).stdout.splitlines()
    running, tried, deploy_jobs = [], [], []
    for commit, merged_at in map(str.split, ahead):
        scope = classify(Path.cwd(), f"{commit}^", commit, merge_base=False)
        # Same rule as deploy.yml. Documentation never went through staging, so it proves nothing either.
        ships = scope["shipped"] and not scope["docs_only"]
        runs = deploys(f"repos/{repo}/actions/workflows/deploy.yml/runs?head_sha={commit}", "workflow_runs")
        jobs = deploys(f"repos/{repo}/commits/{commit}/check-runs?check_name=deploy&filter=all", "check_runs")
        running += [run for run in runs if run["status"] != "completed" and str(run["id"]) != os.environ.get("GITHUB_RUN_ID")]
        deploy_jobs += [job for job in jobs if job["conclusion"] != "skipped"]
        # Held or stopped before its deploy job: the merge itself, the owner's own run, or any run somebody cancelled.
        tried += [run for run in runs if run["event"] == "workflow_dispatch" or run["conclusion"] == "cancelled"
                  or (ships and run["event"] == "push")]
        if not ships:
            continue  # stays off the server: the evidence of the change below it covers this commit too
        pr, reasons = evidence(repo, commit)
        if UNAVAILABLE:
            return "wait", f"GitHub 没答全 {commit} 的记录，下次再看", ""
        if retry and len(deploy_jobs) < 3:
            tried, deploy_jobs, merged_at = [], [], 0
        return *catch_up_decision(commit, time.time() - int(merged_at), running, tried + deploy_jobs, reasons), pr.get("number", "")
    return "current", "main 上会上线的改动，正式站都有了", ""


def emit(path, summary, **values):
    with open(path, "a") as out:
        for key, value in values.items():
            value = str(value).lower() if isinstance(value, bool) else " ".join(str(value).split())
            out.write(f"{key}={value}\n")
    print(summary)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["reuse", "forward", "catch-up"])
    parser.add_argument("--sha", required=True)
    parser.add_argument("--repo")
    parser.add_argument("--url")
    parser.add_argument("--retry", action="store_true")
    parser.add_argument("--github-output", required=True)
    args = parser.parse_args()
    if args.mode == "reuse":
        pr, reasons = evidence(args.repo, args.sha)
        detail = "；".join(reasons) or "已通过 PR 上的 quality 与 staging-deploy"
        emit(args.github_output, f"PR head {pr.get('head', {}).get('sha')}: {detail}", verified=not reasons, detail=detail, pr=pr.get("number", ""))
    elif args.mode == "catch-up":
        state, detail, pr = catch_up(args.repo, args.sha, deployed_sha(args.url), args.retry)
        emit(args.github_output, detail, state=state, detail=detail, pr=pr)
    else:
        deployed = deployed_sha(args.url)
        backwards = moves_backwards(args.sha, deployed, git_is_ancestor)
        detail = f"正式站已是更新的 {deployed}，不退回到 {args.sha}" if backwards else f"正式站当前 {deployed or '未知'}，可以部署 {args.sha}"
        emit(args.github_output, detail, proceed=not backwards)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""What production may deploy after a push to main.

reuse:   the merged tree is exactly a PR head whose latest quality and staging-deploy runs from GitHub
         Actions both succeeded. Only then has this content been through staging; anything else
         (admin merge, stale branch, direct push, skipped or later-failed staging) is unverified and
         production keeps the previous version unless the owner runs Deploy by hand and confirms.
forward: production never moves back to an older commit than the one it is already serving.
"""
import argparse
import json
import subprocess
import sys
from urllib.request import urlopen

REQUIRED = ("quality", "staging-deploy")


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


def gh(path, fallback):
    try:
        return json.loads(subprocess.run(["gh", "api", path], check=True, capture_output=True, text=True).stdout)
    except (subprocess.CalledProcessError, ValueError) as error:
        print(f"{path} unavailable: {error}", file=sys.stderr)
        return fallback


def deployed_sha(url):
    try:
        with urlopen(url.rstrip("/") + "/api/health/ready", timeout=10) as response:
            return json.load(response).get("data", {}).get("gitSha")
    except (OSError, ValueError) as error:
        print(f"production revision unavailable: {error}", file=sys.stderr)
        return None


def emit(path, summary, **values):
    with open(path, "a") as out:
        for key, value in values.items():
            value = str(value).lower() if isinstance(value, bool) else " ".join(str(value).split())
            out.write(f"{key}={value}\n")
    print(summary)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["reuse", "forward"])
    parser.add_argument("--sha", required=True)
    parser.add_argument("--repo")
    parser.add_argument("--url")
    parser.add_argument("--github-output", required=True)
    args = parser.parse_args()
    if args.mode == "reuse":
        pulls = gh(f"repos/{args.repo}/commits/{args.sha}/pulls", [])
        head = next((pr["head"]["sha"] for pr in pulls if pr.get("merged_at")), None)
        merged_tree = subprocess.run(["git", "rev-parse", f"{args.sha}^{{tree}}"], capture_output=True, text=True).stdout.strip()
        head_tree = gh(f"repos/{args.repo}/git/commits/{head}", {}).get("tree", {}).get("sha") if head else None
        runs = gh(f"repos/{args.repo}/commits/{head}/check-runs?filter=all&per_page=100", {}).get("check_runs", []) if head else []
        verified, reasons = reuse_decision(merged_tree, head_tree, runs)
        detail = "已通过 PR 上的 quality 与 staging-deploy" if verified else "；".join(reasons)
        emit(args.github_output, f"PR head {head}: {detail}", verified=verified, detail=detail)
    else:
        deployed = deployed_sha(args.url)
        backwards = moves_backwards(args.sha, deployed, git_is_ancestor)
        detail = f"正式站已是更新的 {deployed}，不退回到 {args.sha}" if backwards else f"正式站当前 {deployed or '未知'}，可以部署 {args.sha}"
        emit(args.github_output, detail, proceed=not backwards)


if __name__ == "__main__":
    main()

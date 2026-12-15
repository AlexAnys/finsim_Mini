#!/usr/bin/env python3
"""Decide whether one Deploy Staging run deploys, so a draft can never pass the required check.

GitHub counts a skipped job as passing, and may start no run for "ready for review" seconds after a
push (PR #61, 2026-12-15: the push's run skipped as a draft and auto-merge took that as a pass).
The live PR state decides; a draft run reports under another name; a push run whose PR is already
ready waits for the "ready" run to claim the commit and deploys itself only if none does.
"""
import argparse
import json
import subprocess
import sys
import time

REQUIRED = "staging-deploy"


def decide(draft, checks):
    """'draft', 'covered' (another run deploys or passed this commit) or 'deploy'."""
    if draft:
        return "draft"
    for check in checks:
        if check.get("name") == REQUIRED and (check.get("app") or {}).get("slug") == "github-actions":
            if check.get("status") != "completed" or check.get("conclusion") == "success":
                return "covered"
    return "deploy"


def resolve(event_draft, read_live_draft, read_checks, sleep=time.sleep, wait=60, step=10):
    live = read_live_draft()
    draft = event_draft if live is None else live
    mode, waited = decide(draft, read_checks()), 0
    while mode == "deploy" and event_draft and waited < wait:
        sleep(step)
        waited += step
        mode = decide(draft, read_checks())
    return mode


def gh(path, fallback):
    try:
        return json.loads(subprocess.run(["gh", "api", path], check=True, capture_output=True, text=True).stdout)
    except (subprocess.CalledProcessError, ValueError) as error:
        print(f"{path} unavailable: {error}", file=sys.stderr)
        return fallback


def main():
    parser = argparse.ArgumentParser()
    for flag in ["--event", "--repo", "--github-output"]:
        parser.add_argument(flag, required=True)
    args = parser.parse_args()
    pr = json.load(open(args.event))["pull_request"]
    event_draft = bool(pr.get("draft"))
    mode = resolve(
        event_draft,
        lambda: gh(f"repos/{args.repo}/pulls/{pr['number']}", {}).get("draft"),
        lambda: gh(f"repos/{args.repo}/commits/{pr['head']['sha']}/check-runs?check_name={REQUIRED}&filter=all&per_page=100", {}).get("check_runs", []),
    )
    print(f"event draft={event_draft} -> staging route: {mode}")
    with open(args.github_output, "a") as output:
        output.write(f"mode={mode}\n")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Rings the bell: a red check on the draft pull request of the branch claude/bell. Claude on duty watches that pull
request and wakes up (.github/feature-fix.md).

For every open issue that production is down, that a merged change is not on production, or that a feature keeps
failing: when it opens (or opens again), and once a day while it stays open, three times in all; once when changing
code cannot help.
Several issues at the same time are one ring, and what rang before is read back from the checks themselves.
Outsiders can open issues but not label them, and can neither add a check nor comment on that locked pull request.
"""
import argparse
import datetime as dt
import os
import re

from feature_watch_notify import when
from production_watch_notify import GitHub

LABELS = ('prod-rescue', 'deploy-behind', 'feature-failure')
DAY = dt.timedelta(days=1)
RINGS = 3
NOT_OURS = re.compile(r'"triage": "(account|upstream)"')   # written by feature_watch_notify.py


def due(issues, rung, since, now):
    """What to ring for, as 'label #number'. issues: [(label, issue, when it opened)]; since: older ones were there
    before the bell."""
    names = []
    for label, issue, opened in issues:
        if issue['user']['login'] != 'github-actions[bot]' or opened < since:
            continue
        times = [when(check['completed_at']) for check in rung if re.search(rf"#{issue['number']}\b", check['name'])]
        times = [time for time in times if time >= opened]
        if not times or (now - max(times) >= DAY and len(times) < RINGS and not NOT_OURS.search(issue['body'] or '')):
            names.append(f"{label} #{issue['number']}")
    return names


def last_opened(github, issue):
    """The same problem within a week reopens its issue (feature_watch_notify.py), and that is news again."""
    events = github.call('GET', f"/issues/{issue['number']}/events?per_page=100")
    return max(when(at) for at in [issue['created_at'], *(e['created_at'] for e in events if e['event'] == 'reopened')])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--test', action='store_true', help='ring without an issue, to hear whether anybody listens')
    test = parser.parse_args().test
    github = GitHub(os.environ['GITHUB_REPOSITORY'], os.environ['GH_TOKEN'], os.environ.get('GITHUB_API_URL'))
    bell = github.call('GET', '/commits/claude/bell')
    rung = github.call('GET', f"/commits/{bell['sha']}/check-runs?filter=all&per_page=100")['check_runs']
    issues = [(label, i, last_opened(github, i)) for label in LABELS for i in github.call('GET', f'/issues?labels={label}&state=open&per_page=100')]
    name = '、'.join(due(issues, rung, when(bell['commit']['committer']['date']), dt.datetime.now(dt.timezone.utc))) or ('试听' if test else '')
    if name:
        github.call('POST', '/check-runs', {'name': name, 'head_sha': bell['sha'], 'status': 'completed', 'conclusion': 'failure'})
    print(f'rang: {name}' if name else 'nothing to ring for')


if __name__ == '__main__':
    main()

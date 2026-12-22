#!/usr/bin/env python3
"""Wake Claude to repair a feature that keeps failing (owner's request 2026-12-22: 坏了要自动去修，不等人去找).

Runs right after feature_watch_notify.py, on the issues it keeps. It only decides whether to call and says so on the
issue; the work itself, and what it may not do, is agent_docs/feature-fix.md. Merging and shipping go through the
normal gates; nothing here changes them.

Called for: broken (repair it) and design (write up the grounds; the owner decides). Not for account trouble (the
owner) or AI service trouble (it recovers). Brakes: one call every GAP, MAX_PER_DAY a day, twice per issue, and the
second time only after a newer version shipped and it failed again. After that the issue goes to the owner.

The issue number is all that is sent. Issues are public and anyone can comment, so only issues and comments written
by this repository's own workflow count. Without the two secrets nothing happens.
"""
import argparse
import datetime as dt
import json
import os
import re
import urllib.error
import urllib.request

from feature_watch_notify import LABEL, read_marker, when
from production_watch_notify import OWNER, GitHub

BOT = 'github-actions[bot]'
CALL = re.compile(r'<!-- feature-fix (\{.*\}) -->')
FIRE_URL = re.compile(r'https://api\.anthropic\.com/v1/claude_code/routines/trig_[A-Za-z0-9]+/fire')
GAP = dt.timedelta(hours=2)
MAX_PER_DAY = 3
MAX_PER_ISSUE = 2
DAY = dt.timedelta(hours=24)


def ours(item):
    return (item.get('user') or {}).get('login') == BOT


def calls_of(comments):
    """The calls this script already made for an issue, oldest first."""
    found = [CALL.search(c['body'] or '') for c in comments if ours(c)]
    return [json.loads(m.group(1)) for m in found if m]


def last_failure(marker):
    return max(when(f['last']) for f in marker['functions'].values())


def decide(issues, calls, sha, now):
    """('call' | 'give-up', issue, marker, attempt) or None. calls maps an issue number to its earlier calls. Pure."""
    made = [when(c['at']) for all_calls in calls.values() for c in all_calls if 'attempt' in c]
    may_call = sum(now - at < DAY for at in made) < MAX_PER_DAY and all(now - at >= GAP for at in made)
    for issue in sorted(issues, key=lambda i: i['number']):
        marker = read_marker(issue)
        if issue['state'] != 'open' or not ours(issue) or not marker or marker.get('triage') not in ('broken', 'design'):
            continue
        earlier = calls.get(issue['number'], [])
        if not earlier:
            if may_call:
                return 'call', issue, marker, 1
            continue
        last = earlier[-1]
        # Still failing after something newer shipped? Otherwise the first call is still being worked on, or its
        # change waits for the owner's consent.
        if 'attempt' not in last or last['sha'] == sha or last_failure(marker) <= when(last['at']) or now - when(last['at']) < DAY:
            continue
        if last['attempt'] >= MAX_PER_ISSUE:
            return 'give-up', issue, marker, last['attempt']
        if may_call:
            return 'call', issue, marker, last['attempt'] + 1
    return None


def words(action, marker, attempt):
    if action == 'give-up':
        return f'@{OWNER} 已经叫 Claude 修过 {attempt} 次，中间也上线过新版本，还是在失败，不再自动叫了。要你定：换个人看，还是先把这个功能停下来。'
    if marker['triage'] == 'design':
        return '已经叫 Claude 来看这个功能的设计。看完会在这里写依据和建议，不会直接改；留、改还是去掉由负责人定。'
    return ('已经叫 Claude 来查原因并修。' if attempt == 1 else '上线过新版本后还在失败，再叫一次 Claude 来修。') + '修好后照常经过审查和检查才会上线。'


def fire(url, token, number):
    """Wake the scheduled task. Never prints the address, the token or the answer."""
    request = urllib.request.Request(url, method='POST', data=json.dumps({'text': f'feature-failure issue #{number}'}).encode(), headers={
        'Authorization': f'Bearer {token}', 'anthropic-version': '2023-06-01',
        'anthropic-beta': 'experimental-cc-routine-2026-04-01', 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code
    except (urllib.error.URLError, TimeoutError):
        return 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--health', required=True)
    args = parser.parse_args()
    url, token = os.environ.get('FEATURE_FIX_FIRE_URL', ''), os.environ.get('FEATURE_FIX_FIRE_TOKEN', '')
    if not url or not token:
        print('automatic repair is not connected yet; nothing to do')
        return
    if not FIRE_URL.fullmatch(url):
        raise SystemExit('FEATURE_FIX_FIRE_URL is not a routine fire URL')
    with open(args.health, encoding='utf-8') as handle:
        sha = json.load(handle)['health']['gitSha']
    now = dt.datetime.now(dt.timezone.utc)
    github = GitHub(os.environ['GITHUB_REPOSITORY'], os.environ['GH_TOKEN'], os.environ.get('GITHUB_API_URL'))
    issues = [i for i in github.call('GET', f'/issues?labels={LABEL}&state=all&sort=updated&direction=desc&per_page=30')
              if 'pull_request' not in i and ours(i)]
    calls = {i['number']: calls_of(github.call('GET', f"/issues/{i['number']}/comments?per_page=100"))
             for i in issues if i['comments'] and (i['state'] == 'open' or now - when(i['updated_at']) < DAY)}
    decision = decide(issues, calls, sha, now)
    if not decision:
        print('no repair to call for')
        return
    action, issue, marker, attempt = decision
    if action == 'call':
        status = fire(url, token, issue['number'])
        if status != 200:
            print(f'::warning::没叫醒修复任务（HTTP {status}），下次再试。')
            return
    record = {'at': now.isoformat(timespec='seconds'), 'sha': sha, **({'attempt': attempt} if action == 'call' else {'gaveUp': True})}
    github.call('POST', f"/issues/{issue['number']}/comments", {'body': f'{words(action, marker, attempt)}\n<!-- feature-fix {json.dumps(record)} -->'})
    print(f"{action} for issue #{issue['number']}")


if __name__ == '__main__':
    main()

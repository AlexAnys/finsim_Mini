#!/usr/bin/env python3
"""Wake Claude to repair a feature that keeps failing (owner's request 2026-12-22: 坏了要自动去修，不等人去找).

Runs right after feature_watch_notify.py, on the issues it keeps. It only decides whether to call and says so on the
issue; the work itself, and what it may not do, is .github/feature-fix.md. Merging and shipping go through the
normal gates; nothing here changes them.

Called for: broken (repair it, MAX_REPAIRS times) and design (write up the grounds once; from then on the owner
decides). Not for account trouble (the owner) or AI service trouble (it recovers). A repair that already exists, also
one written for another issue, is waited for. A further one is called for only when the last is live and the feature
failed again, or when a day went by without one. Every way this can get stuck ends in one message to the owner.
Brakes over all issues: one call every GAP, MAX_PER_DAY a day.

What was done is kept in the marker of the issue body, which only this repository's workflow writes, and is written
before the call goes out: a call has no idempotency key, so an unclear answer counts as called. Issues are public and
anyone can comment or open a pull request, so comments are never read and only the owner account's pull requests from
this repository's own branches count. The issue number is all that is sent. Without the two secrets nothing happens.
"""
import argparse
import datetime as dt
import http.client
import json
import os
import re
import urllib.error
import urllib.request

from feature_watch_notify import LABEL, MARKER, read_marker, when
from production_watch_notify import OWNER, GitHub

BOT = 'github-actions[bot]'
FIRE_URL = re.compile(r'https://api\.anthropic\.com/v1/claude_code/routines/trig_[A-Za-z0-9]+/fire')
GAP = dt.timedelta(hours=2)
MAX_PER_DAY = 3
MAX_REPAIRS = 2
DAY = dt.timedelta(hours=24)
SHIPPING = dt.timedelta(hours=6)   # merged longer ago than this and still not running: it was held or rolled back
CHECKS = dt.timedelta(hours=1)     # a new pull request gets its checks and review first
SETTLE = dt.timedelta(hours=2)     # failures right after shipping are old pages still open
REVIEW = dt.timedelta(days=2)      # still open after this and not waiting for the owner: whoever wrote it is gone


def ours(issue):
    return (issue.get('user') or {}).get('login') == BOT


def last_failure(marker):
    return max(when(f['last']) for f in marker['functions'].values())


def repair_of(number, pulls, since):
    """The pull request that repairs this issue: one that is open, or else the newest one merged since then."""
    linked = re.compile(rf'关联[^\n]*#{number}(?!\d)')   # one may repair several issues: 关联 #5、#7
    mine = [p for p in pulls if linked.search(p.get('body') or '') and (p.get('user') or {}).get('login') == OWNER
            and ((p['head'].get('repo') or {}).get('full_name')) == p['base']['repo']['full_name']]
    still_open = [p for p in mine if p['state'] == 'open']
    merged = [p for p in mine if p.get('merged_at') and when(p['merged_at']) > since]
    return max(still_open, key=lambda p: p['number']) if still_open else max(merged, key=lambda p: when(p['merged_at']), default=None)


def closed_unproven(marker):
    """A quiet day closes issues about endpoints and pages: they leave no successes, so nothing shows that it works again."""
    return any(key.startswith(('feature:', 'api:')) and key != 'feature:stats' for key in marker['functions'])


def needs_consent(pull):
    """merge-gate put it in a tier that waits for the owner, and no consent is on record yet."""
    labels = {label['name'] for label in pull.get('labels', [])}
    return bool(labels & {'tier-2', 'tier-3'}) and not labels & {'owner-approved', 'tier-3-owner-ok'} and not re.search(r'合并许可[:：]\s*20\d\d-', pull.get('body') or '')


def next_step(issue, marker, pulls, is_live, deployed_at, now):
    """What this issue needs: ('call', kind), ('tell', what) or None. is_live(commit) is only asked about a merged repair."""
    made = [c for c in marker.get('calls', []) if 'kind' in c]
    # Once the design is in question it stays the owner's decision, also when the old breakdowns are no longer recent.
    kind = 'design' if any(c['kind'] == 'design' for c in made) else marker['triage']
    calls = [c for c in made if c['kind'] == kind]
    since = when(calls[-1]['at'] if calls else issue['created_at'])
    if kind == 'design':
        if not calls:
            return 'call', kind
        return ('tell', kind) if now - since >= DAY else None
    repair = repair_of(issue['number'], pulls, since)
    if repair and repair['state'] == 'open':
        age = now - when(repair['created_at'])   # not updated_at: anyone can move that with a comment
        if needs_consent(repair):
            return ('tell', f"consent:{repair['number']}") if age >= CHECKS else None
        if age < REVIEW or (calls and now - since < DAY):
            return None   # being worked on or reviewed
    elif repair:
        if not is_live(repair['merge_commit_sha']):
            return ('tell', f"not-live:{repair['number']}") if now - when(repair['merged_at']) >= SHIPPING else None
        if not deployed_at or last_failure(marker) <= max(when(deployed_at), when(repair['merged_at'])) + SETTLE:
            return None   # nothing failed since the repair went live
    elif calls and now - since < DAY:
        return None
    elif calls and last_failure(marker) <= since:
        return 'tell', 'no-repair'   # nor anything to tell whether it works again
    return ('call', kind) if len(calls) < MAX_REPAIRS else ('tell', 'give-up')


def decide(issues, pulls, is_live, deployed_at, now):
    """[(action, issue number, kind of call or what to tell)]: at most one call, and everything the owner was not told yet."""
    marked = [(i, m) for i in issues if ours(i) for m in [read_marker(i)] if m and m.get('triage') in ('broken', 'design')]
    past = [c for i in issues if ours(i) for c in (read_marker(i) or {}).get('calls', [])]
    tries = [c for c in past if 'kind' in c or c['told'].startswith('refused')]
    may_call = all(now - when(c['at']) >= GAP for c in tries) and sum('kind' in c and now - when(c['at']) < DAY for c in tries) < MAX_PER_DAY
    told_pulls = {c['told'] for c in past if ':' in c.get('told', '')}   # said once, however many issues that one repairs
    steps = []
    # Issues nobody was called for yet go first; a second try waits.
    for issue, marker in sorted(marked, key=lambda pair: (any('kind' in c for c in pair[1].get('calls', [])), pair[0]['number'])):
        step = next_step(issue, marker, pulls, is_live, deployed_at, now)
        if not step:
            continue
        action, what = step
        # Closed means it works again, so nothing is left to repair. What waits for the owner still does,
        # and so does a call nobody answered when only a quiet day closed the issue.
        if issue['state'] != 'open' and (action == 'call' or not (what.startswith(('design', 'consent:')) or (what == 'no-repair' and closed_unproven(marker)))):
            continue
        if action == 'call':
            if may_call:
                steps.append((action, issue['number'], what))
            may_call = False
        elif what not in told_pulls and all(c.get('told') != what for c in marker.get('calls', [])):
            steps.append((action, issue['number'], what))
            told_pulls |= {what} if ':' in what else set()
    return steps


def message(what):
    """For the owner, who does not read code. One line, what happened and what is needed."""
    what, _, pull = what.partition(':')
    return f'@{OWNER} ' + {
        'consent': f'修复写好了，在等你同意：#{pull}。改了什么写在那边开头。',
        'not-live': f'修复 #{pull} 合并了，但正式站上跑的还是没修好的版本，可能是上线时被拦下或退回了。要有人看一下为什么没上去。',
        'no-repair': '叫过 Claude，一天了还没有修复；这之后没有再失败，但可能只是没人再用，看不出好了没有。要你定：要不要换个人看。',
        'give-up': f'为这个问题叫过 {MAX_REPAIRS} 次 Claude，还是在失败，不再自动叫了。要你定：换个人看，还是先把这个功能停下来。',
        'design': '这个功能的做法要你定：留、改还是去掉。Claude 看完会把依据和建议写在上面；上面没有的话，就是没看成。',
        'refused': '叫不醒负责修的 Claude：触发地址或令牌不对，或者那个云端任务停用了。修好之前，坏了的功能不会自动去修。',
    }[what]


def fire(url, token, number):
    """Wake the scheduled task: the HTTP status, or 0 when no answer came. Never prints the address, token or answer."""
    request = urllib.request.Request(url, method='POST', data=json.dumps({'text': f'feature-failure issue #{number}'}).encode(), headers={
        'Authorization': f'Bearer {token}', 'anthropic-version': '2023-06-01',
        'anthropic-beta': 'experimental-cc-routine-2026-04-01', 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code
    except (OSError, http.client.HTTPException):
        return 0


class Record:
    """The calls kept in the marker of an issue's body. The body is read again each time: the list may lag behind."""

    def __init__(self, github, number):
        self.github, self.number = github, number

    def save(self, change):
        """change: old calls -> new calls. Returns the old ones."""
        text = self.github.call('GET', f'/issues/{self.number}')['body']
        marker = read_marker({'body': text})
        before = marker.get('calls', [])
        marker['calls'] = change(before)[-20:]
        start, end = list(MARKER.finditer(text))[-1].span(1)
        self.github.call('PATCH', f'/issues/{self.number}',
                         {'body': text[:start] + json.dumps(marker, ensure_ascii=False, sort_keys=True) + text[end:]})
        return before

    def comment(self, text):
        self.github.call('POST', f'/issues/{self.number}/comments', {'body': text})


def tell(record, what, now):
    entry = {'at': now.isoformat(timespec='seconds'), 'told': what}
    record.save(lambda calls: calls + [entry])
    try:
        record.comment(message(what))
    except Exception:   # not said after all: say it next time
        record.save(lambda calls: [c for c in calls if c != entry])
        raise
    print(f'told the owner about issue #{record.number}: {what}')


def wake(record, url, token, kind, now):
    entry = {'at': now.isoformat(timespec='seconds'), 'kind': kind}
    record.save(lambda calls: calls + [entry])
    status = fire(url, token, record.number)
    if 400 <= status < 500:   # a clear no: nobody was woken, so it does not count as a call
        print(f'::warning::没叫醒修复任务（HTTP {status}），过两小时再试。')
        before = record.save(lambda calls: [c for c in calls if c != entry and c.get('told') != 'refused-try'] + [{'at': entry['at'], 'told': 'refused-try'}])
        if status != 429 and all(c.get('told') != 'refused' for c in before):   # 429: busy
            tell(record, 'refused', now)
        return
    text = {'broken': '已经叫 Claude 来查原因并修。修好后照常经过审查和检查才会上线。',
            'design': '已经叫 Claude 来看这个功能的设计。看完会在这里写依据和建议，不会直接改；留、改还是去掉由负责人定。'}[kind]
    record.comment(text + ('' if status == 200 else '这次没收到回音，先按叫到了算。'))
    print(f'called for issue #{record.number} (HTTP {status or "no answer"})')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--health', required=True)
    args = parser.parse_args()
    url, token = (os.environ.get(name, '').strip() for name in ('FEATURE_FIX_FIRE_URL', 'FEATURE_FIX_FIRE_TOKEN'))
    if not url or not token:
        print('automatic repair is not connected yet; nothing to do')
        return
    if not FIRE_URL.fullmatch(url) or not re.fullmatch(r'[\x21-\x7e]+', token):
        raise SystemExit('FEATURE_FIX_FIRE_URL or FEATURE_FIX_FIRE_TOKEN does not look right')
    with open(args.health, encoding='utf-8') as handle:
        data = json.load(handle)
    running, deployed_at = data['health']['gitSha'], data.get('deployedAt') or ''
    if not re.fullmatch(r'[0-9a-f]{40}', running):
        raise SystemExit('the site does not say which version it runs')
    now = dt.datetime.now(dt.timezone.utc)
    github = GitHub(os.environ['GITHUB_REPOSITORY'], os.environ['GH_TOKEN'], os.environ.get('GITHUB_API_URL'))
    issues = [i for i in github.call('GET', f'/issues?labels={LABEL}&state=all&sort=updated&direction=desc&per_page=100') if 'pull_request' not in i]
    pulls = github.call('GET', '/pulls?state=all&sort=updated&direction=desc&per_page=100')

    def is_live(commit):
        """Does the running version contain this commit? After a rollback it does not, whatever was deployed last."""
        return github.call('GET', f'/compare/{commit}...{running}?per_page=1')['status'] in ('ahead', 'identical')

    steps = decide(issues, pulls, is_live, deployed_at, now)
    for action, number, detail in steps:
        record = Record(github, number)
        if action == 'tell':
            tell(record, detail, now)
        elif github.call('GET', f'/issues/{number}')['state'] == 'open':   # the list may lag behind
            wake(record, url, token, detail, now)
    if not steps:
        print('no repair to call for')


if __name__ == '__main__':
    main()

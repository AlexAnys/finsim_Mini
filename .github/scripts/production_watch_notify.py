#!/usr/bin/env python3
"""Write down on GitHub what the production watch did (先救再报, owner's rule 2026-12-20). Claude on duty is woken by
the bell (ring.py) and tells the owner.

Called by .github/workflows/production-watch.yml with the exit code of scripts/ops/rescue.sh:
10 rescued, 20 a person is needed, 30 the server could not be reached and the public site is down.
One open issue labelled prod-rescue collects an incident; later events are comments on it. The same
"a person is needed" state is repeated at most once an hour so a long outage does not flood the owner.
The report holds only states, sizes and times (IPs already masked by the workflow).
"""
import argparse
import datetime as dt
import json
import os
import re
import urllib.error
import urllib.request

LABEL = 'prod-rescue'
REPEAT_MINUTES = 60
HEADLINE = {
    10: '正式站出了问题，已自动恢复',
    20: '正式站有问题，自动恢复后仍需要人处理',
    30: '连不上服务器，正式站也打不开，需要人处理',
}
KEY_LINE = ('开始恢复', '做了', '结果', '需要人处理', '值守没能')
MARKER = re.compile(r'<!-- prod-watch code=(\d+) -->')


def beijing(now):
    return (now + dt.timedelta(hours=8)).strftime('%m-%d %H:%M')


def message(code, report, now, run_url):
    lines = [line.strip() for line in report.splitlines() if line.strip().startswith(KEY_LINE)]
    if code == 30:
        lines.append('需要人处理：从 GitHub 连不上服务器，自动恢复做不了；请看服务器是否开着、阿里云控制台有无告警。')
    bullets = '\n'.join(f'- {line}' for line in lines) or '- （没有记录到具体步骤，见完整记录）'
    return (
        f'{HEADLINE[code]}（北京时间 {beijing(now)}）。\n\n{bullets}\n\n'
        f'<details><summary>完整记录</summary>\n\n```\n{report.strip()}\n```\n</details>\n\n'
        f'运行记录：{run_url}\n\n'
        '_自动值守（先救再报）每 10 分钟检查一次正式站，只会做这几步：停试用站编译、释放编译引擎内存、'
        '清旧编译缓存、拉起或重启网站程序。停正式站、删数据、改账号、花钱仍等负责人决定。_\n'
        f'<!-- prod-watch code={code} -->'
    )


def decide(code, issue, last_body, now, server_events=False):
    """What to do: ('create', None), ('comment', number) or ('skip', reason).

    New events from the server's own cron are always reported: the workflow marks them read afterwards.
    """
    if issue is None:
        return 'create', None
    if server_events:
        return 'comment', issue['number']
    updated = dt.datetime.fromisoformat(issue['updated_at'].replace('Z', '+00:00'))
    found = MARKER.findall(last_body or '')
    same = bool(found) and int(found[-1]) == code
    if code in (20, 30) and same and now - updated < dt.timedelta(minutes=REPEAT_MINUTES):
        return 'skip', f'same state reported {int((now - updated).total_seconds() // 60)} minutes ago'
    return 'comment', issue['number']


class GitHub:
    def __init__(self, repo, token, api=None):
        self.base = f"{api or 'https://api.github.com'}/repos/{repo}"
        self.token = token

    def call(self, method, path, body=None):
        request = urllib.request.Request(
            self.base + path, method=method, data=None if body is None else json.dumps(body).encode(),
            headers={'Authorization': f'Bearer {self.token}', 'Accept': 'application/vnd.github+json',
                     'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json'})
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read() or 'null')

    def open_issue(self):
        issues = self.call('GET', f'/issues?labels={LABEL}&state=open&sort=created&direction=desc&per_page=5')
        issues = [i for i in issues if 'pull_request' not in i]
        return issues[0] if issues else None

    def last_body(self, issue):
        if not issue['comments']:
            return issue['body']
        page = (issue['comments'] - 1) // 100 + 1
        return self.call('GET', f"/issues/{issue['number']}/comments?per_page=100&page={page}")[-1]['body']

    def ensure_label(self, name=LABEL, color='b60205', description='正式站自动值守（先救再报）的记录'):
        try:
            self.call('POST', '/labels', {'name': name, 'color': color, 'description': description})
        except urllib.error.HTTPError as error:
            if error.code != 422:  # 422: it already exists
                raise


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--code', type=int, required=True, choices=sorted(HEADLINE))
    parser.add_argument('--report', required=True)
    parser.add_argument('--run-url', required=True)
    args = parser.parse_args()
    now = dt.datetime.now(dt.timezone.utc)
    with open(args.report, encoding='utf-8') as handle:
        report = handle.read()[-6000:]
    github = GitHub(os.environ['GITHUB_REPOSITORY'], os.environ['GH_TOKEN'], os.environ.get('GITHUB_API_URL'))
    issue = github.open_issue()
    action, target = decide(args.code, issue, github.last_body(issue) if issue else None, now, '=== code=' in report)
    text = message(args.code, report, now, args.run_url)
    if action == 'create':
        github.ensure_label()
        created = github.call('POST', '/issues', {'title': f'{HEADLINE[args.code]}（{beijing(now)}）', 'body': text, 'labels': [LABEL]})
        print(f"opened issue #{created['number']}")
    elif action == 'comment':
        github.call('POST', f'/issues/{target}/comments', {'body': text})
        print(f'commented on issue #{target}')
    else:
        print(f'not repeated: {target}')


if __name__ == '__main__':
    main()

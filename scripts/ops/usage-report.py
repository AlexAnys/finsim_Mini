#!/usr/bin/env python3
"""Print the feature-usage summary (counts only, no names) for the biweekly feature review.

Run on the server:  python3 <root>/current/scripts/ops/usage-report.py <root> production|staging [days]
It calls the app's own /api/cron/usage-report on localhost with the private CRON_TOKEN, like cron.py.
Output has numbers per feature, never names, e-mail addresses or ids, so it is safe for an operator's terminal;
GitHub Actions logs of this repository are public, so ask the product owner before printing it there.
"""
import argparse
import json
from pathlib import Path
from urllib.request import Request, urlopen

AREA = {'teacher': '老师', 'student': '学生', 'shared': '所有人', 'admin': '管理员'}
TIER = {'core': '核心', 'standard': '普通', 'experiment': '试做'}


def token(root):
    for line in (Path(root) / '.env').read_text().splitlines():
        if line.startswith('CRON_TOKEN='):
            return line.split('=', 1)[1].strip().strip("'\"")
    raise SystemExit('CRON_TOKEN missing')


def fetch(root, environment, days):
    port = 3000 if environment == 'production' else 3001
    request = Request(f'http://127.0.0.1:{port}/api/cron/usage-report?days={days}', headers={'x-cron-token': token(root)})
    with urlopen(request, timeout=60) as response:
        payload = json.load(response)
    if payload.get('success') is not True:
        raise SystemExit('usage report failed: ' + str(payload.get('error', {}).get('code')))
    return payload['data']


def render(report):
    t = report['totals']
    lines = [
        f"# 功能使用汇总（近 {report['days']} 天，{report['since'][:10]} 至 {report['until'][:10]}）",
        '',
        f"用过的学生 {t['people']['student']} 人，老师 {t['people']['teacher']} 人，管理员 {t['people']['admin']} 人；"
        f"AI 调用 {t['aiCalls']} 次（约 ${t['aiCostUSD']:.2f}）；反馈 {t['feedback']} 条。",
    ]
    for area, label in AREA.items():
        rows = [f for f in report['features'] if f['area'] == area]
        if not rows:
            continue
        lines += ['', f'## {label}的功能', '', '| 功能 | 级别 | 学生 | 老师和管理员 | 打开 | 主要动作 | 反馈 | 最近一次 |', '|---|---|---|---|---|---|---|---|']
        for f in rows:
            actions = ' · '.join(f"{f['actionLabels'].get(a, a)} {n}" for a, n in f['actions'].items()) or '—'
            last = (f['lastAt'] or '—')[:10]
            p = f['people']
            lines.append(f"| {f['name']} | {TIER.get(f['tier'], f['tier'])} | {p['student']} | {p['teacher'] + p['admin']} | {f['opens']} | {actions} | {f['feedback']} | {last} |")
    lines += ['', '## AI 用在哪', '', '| 用途 | 用在 | 调用 | 失败 | 人数 | 费用（美元） |', '|---|---|---|---|---|---|']
    for r in report['ai']:
        lines.append(f"| {r['label']} | {'、'.join(r['usedBy']) or '—'} | {r['calls']} | {r['failed']} | {r['people']} | {r['costUSD']:.2f} |")
    if report['unknownFeatures']:
        lines += ['', '目录外的旧记录：' + '、'.join(f"{u['feature']} {u['events']} 条" for u in report['unknownFeatures'])]
    return '\n'.join(lines)


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('root')
    p.add_argument('environment', choices=['production', 'staging'])
    p.add_argument('days', nargs='?', type=int, default=14)
    p.add_argument('--json', action='store_true', help='print the raw JSON instead of the table')
    a = p.parse_args()
    if not 1 <= a.days <= 180:
        raise SystemExit('days must be 1-180')
    data = fetch(a.root, a.environment, a.days)
    print(json.dumps(data, ensure_ascii=False, indent=2) if a.json else render(data))

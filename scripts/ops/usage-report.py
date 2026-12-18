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
TASK = {'simulation': '模拟对话', 'quiz': '测验', 'subjective': '主观题'}
FAILURE = {'evidence': 'AI 引用的学生原话在对话里找不到', 'format': 'AI 输出格式不对', 'timeout': '超时', 'provider': 'AI 服务报错', 'missing_data': '缺少作答数据', 'other': '其他'}


def cost(usd, known):
    """known 是记下了费用的调用次数；一次都没记时 0 美元只是「没记」。"""
    return '费用未记录' if known == 0 else f'约 ${usd:.2f}'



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
        f"AI 调用 {t['aiCalls']} 次（{cost(t['aiCostUSD'], t.get('aiCostKnownCalls'))}）；反馈 {t['feedback']} 条。",
    ]
    a = report.get('accounts')
    if a:
        lines.append(f"注册账号：学生 {a['student']}，老师 {a['teacher']}，管理员 {a['admin']}。「回头用」= 在两个不同日子（北京时间）都用过的人数。")
    for area, label in AREA.items():
        rows = [f for f in report['features'] if f['area'] == area]
        if not rows:
            continue
        lines += ['', f'## {label}的功能', '', '| 功能 | 级别 | 学生 | 老师和管理员 | 回头用 | 打开 | 主要动作 | 反馈 | 最近一次 |', '|---|---|---|---|---|---|---|---|---|']
        for f in rows:
            actions = ' · '.join(f"{f['actionLabels'].get(a, a)} {n}" for a, n in f['actions'].items()) or '—'
            last = (f['lastAt'] or '—')[:10]
            p = f['people']
            lines.append(f"| {f['name']} | {TIER.get(f['tier'], f['tier'])} | {p['student']} | {p['teacher'] + p['admin']} | {f.get('returning', '—')} | {f['opens']} | {actions} | {f['feedback']} | {last} |")
    lines += ['', '## AI 用在哪', '', '| 用途 | 用在 | 调用 | 失败 | 人数 | tokens | 费用 |', '|---|---|---|---|---|---|---|']
    for r in report['ai']:
        lines.append(f"| {r['label']} | {'、'.join(r['usedBy']) or '—'} | {r['calls']} | {r['failed']} | {r['people']} | {r.get('tokens', '—')} | {cost(r['costUSD'], r.get('costKnownCalls'))} |")
    if report.get('tasks'):
        lines += ['', '## 这段时间交的作业', '', '| 类型 | 有人交的任务 | 交过的学生 | 提交份数 | 已批改 | 已公布 | 待老师复核 | 批改失败 | 失败后还没成绩 | 有成绩的人次 | 平均得分率 | 低于 60% |', '|---|---|---|---|---|---|---|---|---|---|---|---|']
        for r in report['tasks']:
            avg = '—' if r['avgPercent'] is None else f"{r['avgPercent']:.1f}%"
            lines.append(f"| {TASK.get(r['taskType'], r['taskType'])} | {r['tasks']} | {r['students']} | {r['submissions']} | {r['graded']} | {r['released']} | {r['needsReview']} | {r['failed']} | {r.get('failedWithoutScore', '—')} | {r['gradedStudents']} | {avg} | {r['lowScoreStudents']} |")
    gr = report.get('gradingRuns')
    if gr and gr['runs']:
        sec = gr.get('seconds')
        timing = f"；单次耗时中位 {sec['median']} 秒、九成在 {sec['p90']} 秒内、最长 {sec['max']} 秒（整次批改上限 90 秒）" if sec else ''
        teaching = f"；新教学模式 {gr['teachingReviews']} 次" if gr.get('teachingReviews') else ''
        lines += ['', f"模拟对话 AI 批改调用 {gr['runs']} 次（失败 {gr['failed']} 次），其中第一遍引用的学生原话对不上、带提示重批 {gr['evidenceRetries']} 次{teaching}{timing}。"]
    if report.get('releaseModes'):
        lines += ['', '公布方式（这段时间有人交的任务）：' + '；'.join(f"{TASK.get(r['taskType'], r['taskType'])} 老师统一公布 {r['manual']} · 批完自动公布 {r['autoImmediate']} · 定时公布 {r['autoScheduled']}" for r in report['releaseModes'])]
    gf = report.get('gradingFailures')
    if gf and gf['events']:
        lines += ['', f"## 批改失败的原因（共 {gf['events']} 次，含后来重新批改成功的）", '', '| 类型 | 原因 | 次数 |', '|---|---|---|']
        for r in gf['byReason']:
            lines.append(f"| {TASK.get(r['taskType'], r['taskType'])} | {FAILURE.get(r['reason'], r['reason'])} | {r['events']} |")
        lines += ['', '按天（北京时间）：' + ' · '.join(f"{d['day'][5:]} {d['events']}" for d in gf['byDay'])]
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

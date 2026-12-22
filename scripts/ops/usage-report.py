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
EVIDENCE = [('exact', '原样找到'), ('loose', '只差标点空格'), ('client', '其实是客户的话'), ('joined', '把几句拼成一句'), ('missing', '都找不到')]
ADVICE = {'redesign': '建议改设计', 'drop': '考虑去掉', 'fix': '留着，修好就行', 'not_ours': '留着，不是它的问题'}
THINKING = {'enabled': '开深度思考', 'disabled': '不开深度思考'}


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
    if report.get('trouble'):
        lines += ['', '## 出过问题的功能（最多看近 30 天；建议按失败和使用数据算出来，留、改、去掉由负责人定）', '', '| 功能 | 级别 | 建议 | 依据 | 失败原因 | 挡住人的提示 |', '|---|---|---|---|---|---|']
        for r in report['trouble']:
            reasons = '；'.join(f"{x['reason']}{'（' + x['signature'] + '）' if x['signature'] else ''} {x['count']} 次" for x in r['reasons']) or '—'
            blocked = '；'.join(f"{x['code']} {x['count']} 次" for x in r['blocked']) or '—'
            lines.append(f"| {r['name']} | {TIER.get(r['tier'], '—')} | {ADVICE.get(r['advice'], r['advice'])} | {'；'.join(r['because'])} | {reasons} | {blocked} |")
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
        models = '；实际用的模型：' + ' · '.join(f"{m['model']} {m['runs']} 次" for m in gr['byModel']) if gr.get('byModel') else ''
        lines += ['', f"模拟对话 AI 批改调用 {gr['runs']} 次（失败 {gr['failed']} 次），其中第一遍引用的学生原话对不上、带提示重批 {gr['evidenceRetries']} 次{teaching}{timing}{models}。"]
    gs = report.get('gradingSettings')
    if gs:
        d = gs.get('defaults')
        base = f"默认 {d['model']}、温度 {d['temperature']}、{THINKING.get(d['thinking'], d['thinking'])}、每份最多 {d['timeoutSeconds']} 秒" if d else '默认设置读不到（批改服务没配置）'
        overrides = '；'.join(
            f"{o['teachers']} 位老师改成 {o['model'] or '默认模型'}、{'温度没改' if o['temperature'] is None else '温度 ' + str(o['temperature'])}、{THINKING.get(o['thinking'], o['thinking'])}{'、加了补充要求' if o['extraPrompt'] else ''}"
            for o in gs['teacherOverrides']) or '没有老师改过'
        lines += ['', f"模拟对话批改设置：{base}；{overrides}。"]
    gc = report.get('gradingChecks')
    if gc and gc['graded']:
        lines += ['', f"模拟对话批完 {gc['graded']} 次，其中交老师复核、先不出分 {gc['heldForReview']} 次。"]
        if gc['checked']:
            lines += ['', f"## 引用的学生原话核对（记下核对结果的 {gc['checked']} 次批改；重问 {gc['retried']} 次，其中重问本身出错 {gc['retryFailed']} 次）", '', '| 引用 | 第一遍 | 最后 |', '|---|---|---|']
            for key, label in EVIDENCE:
                lines.append(f"| {label} | {gc['firstPass'][key]} | {gc['final'][key]} |")
            lines.append(f"| 合计 | {gc['firstPass']['checked']} | {gc['final']['checked']} |")
    if report.get('releaseModes'):
        lines += ['', '公布方式（这段时间有人交的任务）：' + '；'.join(f"{TASK.get(r['taskType'], r['taskType'])} 老师统一公布 {r['manual']} · 批完自动公布 {r['autoImmediate']} · 定时公布 {r['autoScheduled']}" for r in report['releaseModes'])]
    gf = report.get('gradingFailures')
    if gf and (gf['events'] or gf.get('retried')):
        retried = f"；另有 {gf['retried']} 次失败后自动重批" if gf.get('retried') else ''
        lines += ['', f"## 批改失败的原因（交给老师 {gf['events']} 次，含后来重新批改成功的{retried}）", '', '| 类型 | 原因 | 交给老师 | 自动重批 |', '|---|---|---|---|']
        for r in gf['byReason']:
            lines.append(f"| {TASK.get(r['taskType'], r['taskType'])} | {FAILURE.get(r['reason'], r['reason'])} | {r['events']} | {r.get('retried', '—')} |")
        if gf['byDay']:
            lines += ['', '交给老师的按天（北京时间）：' + ' · '.join(f"{d['day'][5:]} {d['events']}" for d in gf['byDay'])]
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

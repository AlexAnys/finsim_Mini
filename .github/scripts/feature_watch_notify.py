#!/usr/bin/env python3
"""Open, update and close GitHub issues for core features that fail in a row (owner's request 2026-12-22).

Called by .github/workflows/production-watch.yml with the JSON of scripts/ops/feature-health.py. One issue per
problem, labelled feature-failure: AI service trouble that hits several features shares one issue, everything else
gets one per feature. The issue body carries a marker with what was already reported, so the same failures are
never reported twice; a new cause or a further feature is a comment; recovery is a comment and closes the issue;
new failures within REOPEN_DAYS reopen it. Rules for the owner: agent_docs/feature-watch.md.

Issues are public: only feature names, counts, times, error classes and versions, never names, ids or raw errors.
"""
import argparse
import datetime as dt
import json
import os
import re

from production_watch_notify import OWNER, GitHub, beijing

LABEL = 'feature-failure'
REOPEN_DAYS = 7
API_QUIET = dt.timedelta(hours=24)   # failing endpoints leave no successes to compare with
SETTLED = dt.timedelta(hours=2)     # RECOVER_QUIET_MS in feature-health.service.ts
MARKER = re.compile(r'<!-- feature-watch (\{.*\}) -->')

REASON = {
    'quota': 'AI 服务账号的余额或额度用完了',
    'auth': 'AI 服务不认我们的钥匙',
    'not_configured': '网站上没有配置好 AI 服务',
    'rate_limit': 'AI 服务限流，短时间内请求太多',
    'provider': 'AI 服务报错',
    'timeout': 'AI 服务在规定时间内没有答完',
    'content_blocked': 'AI 服务拒绝处理这段内容',
    'evidence': 'AI 引用的学生原话在对话里找不到',
    'format': 'AI 返回的内容格式不对',
    'missing_data': '批改需要的作答或任务数据缺失',
    'attachment': '作业附件读不出来',
    'stuck': '处理到一半停住，超过了时限',
    'database': '数据库报错',
    'code': '网站程序出错',
    'other': '暂时归不了类',
}
NEEDS_OWNER = {
    'quota': '不是代码问题，要给 AI 服务账号充值或换账号。',
    'auth': '不是代码问题，要检查服务器上的 AI 钥匙是否过期或被换掉。',
    'not_configured': '不是代码问题，要检查服务器上的 AI 设置。',
}
UPSTREAM = {'rate_limit', 'provider', 'timeout'}
# One cause behind several features: they share one issue.
SHARED = {**{reason: 'ai-service' for reason in set(NEEDS_OWNER) | UPSTREAM}, 'database': 'database'}
CODE = {
    'chat': 'app/api/ai/chat/route.ts、lib/services/ai.service.ts',
    'grading': 'lib/services/grading.service.ts、lib/services/async-job.service.ts',
    'buddy': 'lib/services/study-buddy.service.ts',
    'task_draft': 'app/api/ai/task-draft/、lib/services/course-knowledge-source.service.ts',
    'import': 'lib/services/question-bank.service.ts、lib/services/course-knowledge-source.service.ts',
    'prep_tools': 'lib/services/ai-work-assistant.service.ts',
    'insights': 'lib/services/insights.service.ts、lib/services/weekly-insight.service.ts',
}


def when(text):
    return dt.datetime.fromisoformat(text.replace('Z', '+00:00'))


def read_marker(issue):
    found = MARKER.findall(issue.get('body') or '')
    try:
        return json.loads(found[-1]) if found else None
    except ValueError:
        return None


def marker_text(tracked):
    return f'<!-- feature-watch {json.dumps(tracked, ensure_ascii=False, sort_keys=True)} -->'


def with_marker(text, tracked):
    """The same issue text with only the hidden notes brought up to date."""
    *_, last = MARKER.finditer(text)
    return text[:last.start()] + marker_text(tracked) + text[last.end():]


def top_reason(function):
    return function['incident']['reasons'][0]['reason']


def broken(function):
    return function['incident']['recoveredAt'] is None


def unfinished(function):
    """Still broken, or working again but some of the failed work has no score yet."""
    return broken(function) or bool(function['incident']['withoutScore'])


def reason_text(row):
    return REASON.get(row['reason'], REASON['other']) + (f"（{row['signature']}）" if row['signature'] else '')


def span(delta):
    minutes = max(0, int(delta.total_seconds() // 60))
    if minutes < 120:
        return f'{minutes} 分钟'
    return f'{minutes // 60} 小时' if minutes < 2880 else f'{minutes // 1440} 天'


def function_lines(function):
    """One feature in plain words, for the owner."""
    i = function['incident']
    first, last = beijing(when(i['startedAt'])), beijing(when(i['lastFailureAt']))
    period = first if first == last else f'{first} 到 {last}'
    if function['key'] == 'grading':   # a grading job only counts as failed after its automatic retries
        what = f"{i['affected'] or i['failures']} 份作业自动重批 3 次都没成功"
    else:
        what = f"失败 {i['failures']} 次" + (f"，影响 {i['affected']} {i['unit']}" if i['affected'] else '')
    lines = [f"**{function['name']}**：北京时间 {period}，{what}。"]
    causes = [f"{reason_text(r)}，{r['count']} 次" for r in i['reasons']]
    lines.append('原因：' + '；'.join(causes) + '。')
    if i['withoutScore']:
        lines.append(f"现在还有 {i['withoutScore']} 份没有成绩，老师在任务的提交列表里能看到，可以重新批改。")
    if not broken(function):
        lines.append(f"北京时间 {beijing(when(i['recoveredAt']))} 起恢复正常。")
    return '- ' + ''.join(lines)


def code_of(key):
    if key in CODE:
        return CODE[key]
    route = key[len('api:'):]
    return f'app{route}/route.ts' if route.startswith('/api/') else '没认出是哪个接口，看网站日志'


def verdict(functions, deployed_at):
    """What to do next. Deployment time is the one clue about our own code that is always available."""
    reasons = [top_reason(f) for f in functions]
    for reason in reasons:
        if reason in NEEDS_OWNER:
            return f'需要负责人处理：{NEEDS_OWNER[reason]}'
    start = min(when(f['incident']['startedAt']) for f in functions)
    since = start - when(deployed_at) if deployed_at else None
    fresh = since is not None and dt.timedelta(0) <= since < dt.timedelta(hours=24)
    if fresh:
        return f'上一次上线后 {span(since)}开始失败，先看那次改动。'
    if all(r in UPSTREAM for r in reasons):
        if not any(broken(f) for f in functions):
            return '更像是 AI 服务那边的短暂问题，已经过去，不用处理。'
        return '更像是 AI 服务那边的问题，不像代码问题；它恢复后这里会自动说明并关单。'
    return '需要看代码或输入哪里变了，修好前可能再出现。'


def body(functions, tracked, health, deployed_at, run_url, now):
    sha = health['gitSha']
    clues = [f"- 正在运行的版本：`{sha[:12]}`" + (f"，北京时间 {beijing(when(deployed_at))} 上线" if deployed_at else '')]
    models = sorted({m for f in functions for m in f['incident']['models']})
    if models:
        clues.append('- 出错时用的模型：' + '、'.join(f'`{m}`' for m in models))
    for f in functions:
        clues.append(f"- {f['name']}的代码：{code_of(f['key'])}")
    clues.append('- 报错原文不公开：在服务器的 AiRun、AsyncJob 表和网站日志里；网站日志可以用 Server Diagnose 工作流取加密的一份')
    head = f'@{OWNER} ' if any(unfinished(f) for f in functions) else ''
    state = ('还在失败' if any(broken(f) for f in functions)
             else '已经恢复，但还有作业没有成绩' if head else '检查时已经恢复')
    return (
        f'{head}核心功能连续失败，{state}（北京时间 {beijing(now)} 检查）。\n\n'
        + '\n'.join(function_lines(f) for f in functions)
        + f'\n\n**下一步**：{verdict(functions, deployed_at)}\n\n'
        + '<details><summary>给修复的线索</summary>\n\n' + '\n'.join(clues) + '\n</details>\n\n'
        + f'检查记录：{run_url}\n\n'
        + '_自动检查写的，只有功能名、次数、时间和原因类别，不含学生姓名、账号和作答。恢复后会在这里说明并关单。_\n'
        + marker_text(tracked)
    )


def title(functions):
    names = '、'.join(f['name'] for f in functions[:3]) + ('等' if len(functions) > 3 else '')
    start = min(when(f['incident']['startedAt']) for f in functions)
    return f"{names}连续失败：{REASON.get(top_reason(functions[0]), REASON['other'])}（{beijing(start)} 起）"


def recovered_text(tracked, functions):
    by_key = {f['key']: f for f in functions}
    lines = []
    ours = False
    for key, seen in tracked['functions'].items():
        if seen.get('over') == 'before':   # its recovery was told before this issue was reopened
            continue
        f = by_key.get(key)
        i = f and f['incident']
        ours = ours or not all(reason in SHARED for reason in seen['reasons'])
        if i and i['recoveredAt']:
            lines.append(function_lines(f))
        elif f and f['lastSuccessAt']:
            lines.append(f"- **{seen['name']}**：最近一次失败是北京时间 {beijing(when(seen['last']))}，之后已经有成功的记录。"
                         + ('那次没批成的作业，以老师端的提交列表为准。' if key == 'grading' else ''))
        else:
            lines.append(f"- **{seen['name']}**：最近一次失败是北京时间 {beijing(when(seen['last']))}，之后 24 小时没有再出现。")
    note = '恢复不等于原因已经修好；7 天内再出现，会重新打开这张单。' if ours else '7 天内再出现，会重新打开这张单。'
    return '已恢复。\n\n' + '\n'.join(lines) + f'\n\n{note}'


def is_over(key, seen, functions, now):
    """Has this feature worked again since the last failure we reported? None-like cases (nobody used it) say no."""
    f = next((f for f in functions if f['key'] == key), None)
    last = when(seen['last'])
    if f and f.get('ungraded'):   # work that failed days ago still has no score, however well grading works now
        return False
    if f and f['incident']:
        return not unfinished(f)
    if f and f['lastSuccessAt'] and when(f['lastSuccessAt']) > last and now - last >= SETTLED:
        return True
    return key.startswith('api:') and now - last >= API_QUIET


def plan(health, issues, now, deployed_at='', run_url=''):
    """The GitHub calls to make, as (action, issue number or None, payload). Pure, so it can be tested."""
    functions = health['functions']
    known = [(issue, read_marker(issue)) for issue in issues]
    known = [(issue, marker) for issue, marker in known if marker]
    open_issues = [(i, m) for i, m in known if i['state'] == 'open']
    closed = [(i, m) for i, m in known if i['state'] == 'closed' and i.get('closed_at')
              and now - when(i['closed_at']) < dt.timedelta(days=REOPEN_DAYS)]
    # The newest failure of each feature that any issue already told, whatever problem it was filed under then.
    told = {}
    for _, marker in known:
        for key, seen in marker['functions'].items():
            told[key] = max(told.get(key, seen['last']), seen['last'], key=when)

    # Which problem does each failing feature belong to? One already tracked by an open issue stays there.
    groups = {}
    for f in functions:
        if not f['incident']:
            continue
        home = next((m['key'] for _, m in open_issues if f['key'] in m['functions']), None)
        groups.setdefault(home or SHARED.get(top_reason(f), f['key']), []).append(f)

    actions = []
    for issue, marker in open_issues:
        members = groups.pop(marker['key'], [])
        actions += follow_up(issue, marker, members, functions, health, now, deployed_at, run_url)
    for key, members in groups.items():
        issue, marker = next(((i, m) for i, m in closed if m['key'] == key), (None, None))
        new = [f for f in members if f['key'] not in told or when(f['incident']['lastFailureAt']) > when(told[f['key']])]
        if not new:
            continue
        # It was closed, so every feature it named worked again; only what fails now holds it open.
        before = {k: {**seen, 'over': 'before'} for k, seen in (marker or {'functions': {}})['functions'].items()}
        tracked = merge({**(marker or {}), 'key': key, 'functions': before}, new)
        text = body(new, tracked, health, deployed_at, run_url, now)
        still = any(unfinished(f) for f in new)
        if issue is None:
            actions.append(('create', None, {'title': title(new), 'body': text, 'labels': [LABEL], 'close': not still}))
        else:
            number = issue['number']
            actions.append(('edit', number, {'title': title(new), 'body': text, **({'state': 'open'} if still else {})}))
            actions.append(('comment', number, {'body': (f'@{OWNER} 又出现了，重新打开。' if still else '又短暂出现过，检查时已经恢复。')
                                                + '\n\n' + '\n'.join(function_lines(f) for f in new)}))
    return actions


def merge(marker, functions):
    merged = dict(marker['functions'])
    for f in functions:
        reasons = set(merged.get(f['key'], {}).get('reasons', [])) | {top_reason(f)}
        merged[f['key']] = {'name': f['name'], 'last': f['incident']['lastFailureAt'], 'reasons': sorted(reasons)}
    return {'key': marker['key'], 'functions': merged}


def follow_up(issue, marker, members, functions, health, now, deployed_at, run_url):
    number, seen = issue['number'], marker['functions']
    new = [f for f in members if f['key'] not in seen or when(f['incident']['lastFailureAt']) > when(seen[f['key']]['last'])]
    tracked = merge(marker, new)
    for f in functions:   # what still fails now and then has not recovered yet, also when that is too little to report
        value = tracked['functions'].get(f['key'])
        if value and f.get('lastFailureAt') and when(f['lastFailureAt']) > when(value['last']):
            tracked['functions'][f['key']] = {**value, 'last': f['lastFailureAt']}
    for key, value in tracked['functions'].items():
        if not value.get('over') and is_over(key, value, functions, now):
            tracked['functions'][key] = {**value, 'over': True}   # kept: the proof leaves the 24-hour window
    over = all(value.get('over') for value in tracked['functions'].values())
    changed = new or tracked['functions'] != seen
    text = body(members, tracked, health, deployed_at, run_url, now) if members else with_marker(issue['body'], tracked)
    edit = [('edit', number, {'body': text})] if changed and (members or not over) else []
    if over:
        return edit + [('comment', number, {'body': recovered_text(tracked, functions)}), ('edit', number, {'state': 'closed'})]
    news = [f for f in new if broken(f) and (f['key'] not in seen or seen[f['key']].get('over') or top_reason(f) not in seen[f['key']]['reasons'])]
    if news:
        lines = '\n'.join(function_lines(f) for f in news)
        edit.append(('comment', number, {'body': f'情况有变化：\n\n{lines}'}))
    return edit


def apply(github, actions):
    if any(action == 'create' for action, _, _ in actions):
        github.ensure_label(LABEL, 'd93f0b', '核心功能连续失败，自动开的问题单')
    for action, number, payload in actions:
        if action == 'create':
            close = payload.pop('close')
            created = github.call('POST', '/issues', payload)
            print(f"opened issue #{created['number']}")
            if close:
                github.call('PATCH', f"/issues/{created['number']}", {'state': 'closed'})
                print(f"closed issue #{created['number']}: already recovered")
        elif action == 'comment':
            github.call('POST', f'/issues/{number}/comments', payload)
            print(f'commented on issue #{number}')
        else:
            github.call('PATCH', f'/issues/{number}', payload)
            print(f"updated issue #{number}{' (' + payload['state'] + ')' if 'state' in payload else ''}")
    if not actions:
        print('nothing new to report')


def tracked_issues(github):
    """Every open issue, however old, and the closed ones that may be reopened or were just told about."""
    issues, page = [], 1
    while True:
        batch = github.call('GET', f'/issues?labels={LABEL}&state=open&per_page=100&page={page}')
        issues += batch
        if len(batch) < 100:
            break
        page += 1
    issues += github.call('GET', f'/issues?labels={LABEL}&state=closed&sort=updated&direction=desc&per_page=100')
    return [i for i in issues if 'pull_request' not in i]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--health', required=True)
    parser.add_argument('--run-url', required=True)
    args = parser.parse_args()
    with open(args.health, encoding='utf-8') as handle:
        data = json.load(handle)
    now = dt.datetime.now(dt.timezone.utc)
    github = GitHub(os.environ['GITHUB_REPOSITORY'], os.environ['GH_TOKEN'], os.environ.get('GITHUB_API_URL'))
    apply(github, plan(data['health'], tracked_issues(github), now, data.get('deployedAt') or '', args.run_url))


if __name__ == '__main__':
    main()

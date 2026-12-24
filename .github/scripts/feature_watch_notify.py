#!/usr/bin/env python3
"""Open, update and close GitHub issues for features that fail in a row (owner's request 2026-12-22).

Called by .github/workflows/production-watch.yml with the JSON of scripts/ops/feature-health.py. One issue per
problem, labelled feature-failure: AI service trouble that hits several features shares one issue, everything else
gets one per feature. The issue body carries a marker with what was already reported, so the same failures are
never reported twice; a new cause or a further feature is a comment; recovery is a comment and closes the issue;
new failures within REOPEN_DAYS reopen it. Each issue says who acts next (triage): the owner (account), nobody
(the AI service recovers), a repair (broken) or a decision about the feature's design (it keeps coming back).
Rules for the owner: agent_docs/feature-watch.md.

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
QUIET = dt.timedelta(hours=24)   # endpoints and pages leave no successes to compare with
SETTLED = dt.timedelta(hours=2)     # RECOVER_QUIET_MS in feature-health.service.ts
# The same feature going wrong in this many releases, for reasons of our own, is a design question and not one more patch.
# Same number as DESIGN_INCIDENTS in lib/services/feature-trouble.service.ts.
DESIGN_INCIDENTS = 3
DESIGN_WINDOW = dt.timedelta(days=14)
MARKER = re.compile(r'<!-- feature-watch (\{.*\}) -->')

REASON = {
    'quota': 'AI 服务账号的余额或额度不够了',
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
    'stats_wrong': '统计数字和数据库里重算的对不上',
    'code': '网站程序出错',
    'other': '暂时归不了类',
}
# What the hourly check compared: STATS_METRICS in lib/services/stats-check.service.ts.
STATS = {
    'STATS_TASK_SCORES': '老师仪表盘和任务页的均分、有成绩人数、低于 60% 的人数',
    'STATS_TASK_SUBMITTED': '任务的已交人数',
    'STATS_COURSE_INSIGHTS': '数据洞察里每个任务的均分和已交人数',
    'STATS_STUDENT_AVERAGE': '学生自己看到的平均得分',
    'STATS_GRADED_NO_SCORE': '标了已批改、却没有有效分数的作业',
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


def wrong_numbers(functions):
    return all(f['kind'] == 'check' and top_reason(f) == 'stats_wrong' for f in functions)


def low_balance(functions):
    """Nothing fails yet, but the AI account is running out (balanceCheck in feature-health.service.ts)."""
    return all(f['key'] == 'balance' for f in functions)


def reason_text(row):
    detail = STATS.get(row['signature'], row['signature'])
    return REASON.get(row['reason'], REASON['other']) + (f'（{detail}）' if detail else '')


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
    if function['key'] == 'balance':
        what = '剩下的不够用两周了'
    elif function['key'] == 'grading':   # a grading job only counts as failed after its automatic retries
        what = f"{i['affected'] or i['failures']} 份作业自动重批 3 次都没成功"
    elif function['kind'] == 'check':
        what = f"自动对账 {i['failures']} 次{'对不上' if top_reason(function) == 'stats_wrong' else '算不出来'}"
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


def code_of(function):
    if function['key'] in CODE:
        return CODE[function['key']]
    places = []
    for route in function['incident'].get('routes', []):
        if route.startswith('/api/'):
            places.append(f'app{route}/route.ts')
        elif route.startswith('page:'):
            places.append(f"页面在浏览器里出错，功能 {route[len('page:'):]}（页面地址见 lib/features/catalog.ts）")
        elif route == 'check:stats':
            places.append('lib/services/stats-check.service.ts（怎么对的账）、lib/metrics/scores.ts、lib/services/dashboard.service.ts、lib/services/analytics-v2.service.ts')
        else:
            places.append(f'页面 {route}')
    return '、'.join(places) or '没认出是哪个接口，看网站日志'


def episodes_of(key, markers, now):
    """How many releases this feature went wrong in lately, for reasons of our own, over every issue that told it.

    Going wrong three times in one release is one bug nobody has fixed yet, not a verdict on the design."""
    return len({sha for m in markers for sha, start in m['functions'].get(key, {}).get('episodes', {}).items()
                if now - when(start) <= DESIGN_WINDOW})


def triage(functions, markers, now):
    """Who acts next: account (the owner), upstream (wait), design (the owner decides), broken (repair it)."""
    reasons = [top_reason(f) for f in functions]
    if any(r in NEEDS_OWNER for r in reasons):
        return 'account'
    if all(r in UPSTREAM for r in reasons):
        return 'upstream'
    ours = [f for f, r in zip(functions, reasons) if r not in UPSTREAM]
    if any(episodes_of(f['key'], markers, now) >= DESIGN_INCIDENTS for f in ours):
        return 'design'
    return 'broken'


def verdict(functions, deployed_at, nature='broken', times=0):
    """What to do next. Deployment time is the one clue about our own code that is always available."""
    reasons = [top_reason(f) for f in functions]
    for reason in reasons:
        if reason in NEEDS_OWNER:
            return f'需要负责人处理：{NEEDS_OWNER[reason]}'
    if nature == 'design':
        return (f'近 14 天换了 {times} 个版本都出过事，像是设计的问题，先不要再打补丁。要先看这个功能的做法是否合理，再由负责人定留、改还是去掉；'
                '失败和使用数据、建议在管理员「功能使用」页的「要看一看的功能」。')
    start = min(when(f['incident']['startedAt']) for f in functions)
    since = start - when(deployed_at) if deployed_at else None
    fresh = since is not None and dt.timedelta(0) <= since < dt.timedelta(hours=24)
    if fresh:
        return f'上一次上线后 {span(since)}开始失败，先看那次改动。'
    if all(r in UPSTREAM for r in reasons):
        if not any(broken(f) for f in functions):
            return '更像是 AI 服务那边的短暂问题，已经过去，不用处理。'
        return '更像是 AI 服务那边的问题，不像代码问题；它恢复后这里会自动说明并关单。'
    return '像是功能坏了：需要看代码或输入哪里变了，修好前可能再出现。'


def body(functions, tracked, health, deployed_at, run_url, now, nature='broken', times=0):
    sha = health['gitSha']
    clues = [f"- 正在运行的版本：`{sha[:12]}`" + (f"，北京时间 {beijing(when(deployed_at))} 上线" if deployed_at else '')]
    models = sorted({m for f in functions for m in f['incident']['models']})
    if models:
        clues.append('- 出错时用的模型：' + '、'.join(f'`{m}`' for m in models))
    for f in functions:
        if f['key'] == 'balance':   # nothing in the code to look at
            continue
        clues.append(f"- {f['name']}的代码：{code_of(f)}")
        if f['incident'].get('places'):
            clues.append(f"- {f['name']}出错的位置（这一版构建产物里的文件和行列，对回源码的办法见 `.github/feature-fix.md`）："
                         + '、'.join(f'`{p}`' for p in f['incident']['places']))
    clues.append('- 报错原文不公开：在服务器的 AiRun、AsyncJob 表和网站日志里；网站日志可以用 Server Diagnose 工作流取加密的一份')
    head = f'@{OWNER} ' if any(unfinished(f) for f in functions) else ''
    checks = wrong_numbers(functions)
    low = low_balance(functions)
    state = (('还没充值' if low else '还没好' if checks else '还在失败') if any(broken(f) for f in functions)
             else '已经恢复，但还有作业没有成绩' if head else '检查时已经恢复')
    return (
        f'{head}{"AI 账号余额不够了" if low else "统计数字对不上" if checks else "功能连续失败"}，{state}（北京时间 {beijing(now)} 检查）。\n\n'
        + '\n'.join(function_lines(f) for f in functions)
        + f'\n\n**下一步**：{verdict(functions, deployed_at, nature, times)}\n\n'
        + '<details><summary>给修复的线索</summary>\n\n' + '\n'.join(clues) + '\n</details>\n\n'
        + f'检查记录：{run_url}\n\n'
        + '_自动检查写的，只有功能名、次数、时间和原因类别，不含学生姓名、账号和作答。恢复后会在这里说明并关单。_\n'
        + marker_text({**tracked, 'triage': nature})
    )


def title(functions):
    names = '、'.join(f['name'] for f in functions[:3]) + ('等' if len(functions) > 3 else '')
    start = min(when(f['incident']['startedAt']) for f in functions)
    if low_balance(functions):
        return f'AI 账号余额不够了（{beijing(start)} 起）'
    if wrong_numbers(functions):
        return f'统计数字对不上（{beijing(start)} 起）'
    return f"{names}连续失败：{REASON.get(top_reason(functions[0]), REASON['other'])}（{beijing(start)} 起）"


def last_seen(seen):
    """The newest failure, also one that was too little to report."""
    return max(when(seen['last']), when(seen.get('stray') or seen['last']))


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
            lines.append(f"- **{seen['name']}**：最近一次失败是北京时间 {beijing(last_seen(seen))}，" + ('之后自动对账已经对上了。' if key == 'feature:stats' else '现在够用了。' if key == 'balance' else '之后已经有成功的记录。')
                         + ('那次没批成的作业，以老师端的提交列表为准。' if key == 'grading' else ''))
        else:
            lines.append(f"- **{seen['name']}**：最近一次失败是北京时间 {beijing(last_seen(seen))}，之后 24 小时没有再连续失败。")
    note = '恢复不等于原因已经修好；7 天内再出现，会重新打开这张单。' if ours else '7 天内再出现，会重新打开这张单。'
    return '已恢复。\n\n' + '\n'.join(lines) + f'\n\n{note}'


def is_over(key, seen, functions, now):
    """Has this feature worked again since the last failure we reported? None-like cases (nobody used it) say no."""
    f = next((f for f in functions if f['key'] == key), None)
    last = last_seen(seen)
    if f and f.get('ungraded'):   # work that failed days ago still has no score, however well grading works now
        return False
    if f and f['incident']:
        return not unfinished(f)
    if f and f['lastSuccessAt'] and when(f['lastSuccessAt']) > last and now - last >= SETTLED:
        return True
    if key == 'feature:stats':   # wrong numbers do not go away by themselves: only a check that found them right counts
        return False
    return key.startswith(('feature:', 'api:')) and now - last >= QUIET   # api: is how the first version filed them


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
    # An entry marked over='before' is history, not tracking: the feature had recovered before that issue was
    # reopened for something else (follow_up counts it as over, recovered_text leaves it out). Taking it for a home
    # filed new failures under that issue while the feature's own open issue stopped being updated. Without a
    # home the feature is grouped by its cause, as any feature nobody follows: the same key as that issue brings
    # it back there, another key reopens or opens the issue for that problem, and `told` keeps old failures out.
    groups = {}
    for f in functions:
        if not f['incident']:
            continue
        home = next((m['key'] for _, m in open_issues if m['functions'].get(f['key'], {'over': 'before'}).get('over') != 'before'), None)
        # A low balance has its own issue: next to a broken feature it would turn that repair into "wait for the owner".
        cause = f['key'] if f['key'] == 'balance' else SHARED.get(top_reason(f), f['key'])
        groups.setdefault(home or cause, []).append(f)

    def judged(shown, tracked):
        markers = [m for _, m in known] + [tracked]
        times = max(episodes_of(f['key'], markers, now) for f in shown)
        return body(shown, tracked, health, deployed_at, run_url, now, triage(shown, markers, now), times)

    actions = []
    for issue, marker in open_issues:
        members = groups.pop(marker['key'], [])
        actions += follow_up(issue, marker, members, functions, health['gitSha'], now, judged)
    for key, members in groups.items():
        issue, marker = next(((i, m) for i, m in closed if m['key'] == key), (None, None))
        new = [f for f in members if f['key'] not in told or when(f['incident']['lastFailureAt']) > when(told[f['key']])]
        if not new:
            continue
        # It was closed, so every feature it named worked again; only what fails now holds it open.
        before = {k: {**seen, 'over': 'before'} for k, seen in (marker or {'functions': {}})['functions'].items()}
        tracked = merge({**(marker or {}), 'key': key, 'functions': before}, new, health['gitSha'])
        text = judged(new, tracked)
        still = any(unfinished(f) for f in new)
        if issue is None:
            actions.append(('create', None, {'title': title(new), 'body': text, 'labels': [LABEL], 'close': not still}))
        else:
            number = issue['number']
            actions.append(('edit', number, {'title': title(new), 'body': text, **({'state': 'open'} if still else {})}))
            actions.append(('comment', number, {'body': (f'@{OWNER} 又出现了，重新打开。' if still else '又短暂出现过，检查时已经恢复。')
                                                + '\n\n' + '\n'.join(function_lines(f) for f in new)}))
    return actions


def merge(marker, functions, sha):
    merged = dict(marker['functions'])
    for f in functions:
        before = merged.get(f['key'], {})
        episodes = dict(before.get('episodes', {}))
        start = f['incident']['startedAt']
        ours = top_reason(f) not in set(NEEDS_OWNER) | UPSTREAM
        # A start after the last failure we know of is a new time it went wrong; an earlier one is the same time going on.
        if ours and (not episodes or when(start) > when(before['last'])):
            episodes[sha[:12]] = start
        episodes = dict(sorted(episodes.items(), key=lambda item: item[1])[-10:])
        merged[f['key']] = {'name': f['name'], 'last': f['incident']['lastFailureAt'],
                            'reasons': sorted(set(before.get('reasons', [])) | {top_reason(f)}), 'episodes': episodes}
    # calls: what feature_fix_call.py did about this issue. Only it reads them; every rewrite of the body keeps them.
    return {'key': marker['key'], 'functions': merged, **({'calls': marker['calls']} if marker.get('calls') else {})}


def follow_up(issue, marker, members, functions, sha, now, judged):
    number, seen = issue['number'], marker['functions']
    new = [f for f in members if f['key'] not in seen or when(f['incident']['lastFailureAt']) > when(seen[f['key']]['last'])]
    tracked = merge(marker, new, sha)
    for f in functions:   # what still fails now and then has not recovered yet, also when that is too little to report
        value = tracked['functions'].get(f['key'])
        if value and f.get('lastFailureAt') and when(f['lastFailureAt']) > last_seen(value):
            tracked['functions'][f['key']] = {**value, 'stray': f['lastFailureAt']}   # not 'last': one more is no reason to call for a repair
    for key, value in tracked['functions'].items():
        if not value.get('over') and is_over(key, value, functions, now):
            tracked['functions'][key] = {**value, 'over': True}   # kept: the proof leaves the 24-hour window
    over = all(value.get('over') for value in tracked['functions'].values())
    changed = new or tracked['functions'] != seen
    text = judged(members, tracked) if members else with_marker(issue['body'], {**marker, **tracked})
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
        github.ensure_label(LABEL, 'd93f0b', '功能连续失败，自动开的问题单')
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


def grading_line(functions):
    """For the run's log, also when nothing failed: the weekly check reads it to see that real work is being graded.
    The log is public and how much the site is used is not, so no counts or times."""
    grading = next((f for f in functions if f['key'] == 'grading'), None)
    if not grading:
        return '作业批改，最近 24 小时：没有记录'
    ok, failed = ('有' if grading.get(key) else '没有' for key in ('lastSuccessAt', 'lastFailureAt'))
    return f"作业批改，最近 24 小时：{ok}批成的，{failed}失败的，最后一次成功记的模型是 {grading.get('model') or '（没有记录）'}"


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
    return list({i['number']: i for i in reversed(issues) if 'pull_request' not in i}.values())[::-1]   # one may close in between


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
    print(grading_line(data['health']['functions']))


if __name__ == '__main__':
    main()

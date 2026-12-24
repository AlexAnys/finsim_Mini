"""Issues for core features failing in a row (.github/scripts/feature_watch_notify.py, scripts/ops/feature-health.py)."""
import contextlib
import datetime as dt
from http.server import BaseHTTPRequestHandler, HTTPServer
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import threading
import unittest
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[3]
SCRIPTS = ROOT / '.github/scripts'
sys.path.insert(0, str(SCRIPTS))
import feature_watch_notify as watch  # noqa: E402

NOW = dt.datetime(2026, 12, 22, 6, 0, tzinfo=dt.timezone.utc)


def iso(minutes_ago, now=NOW):
    return (now - dt.timedelta(minutes=minutes_ago)).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def function(key='chat', name='学生模拟对话', start=40, last=10, recovered=None, reason='rate_limit', signature='HTTP 429',
             failures=4, kind='ai', unit='人', without_score=None, success=None, routes=(), now=NOW):
    return {'key': key, 'name': name, 'kind': kind, 'lastSuccessAt': None if success is None else iso(success, now), 'incident': {
        'startedAt': iso(start, now), 'lastFailureAt': iso(last, now), 'recoveredAt': None if recovered is None else iso(recovered, now),
        'failures': failures, 'affected': 3, 'unit': unit, 'withoutScore': without_score,
        'reasons': [{'reason': reason, 'signature': signature, 'count': failures}], 'models': ['deepseek-v4-flash'],
        'routes': list(routes)}}


def quiet(key='chat', name='学生模拟对话', success=5):
    return {'key': key, 'name': name, 'kind': 'ai', 'lastSuccessAt': iso(success), 'incident': None}


GRADING = dict(key='grading', name='作业批改', kind='job', unit='份作业', reason='format', signature='too_small @ rubricBreakdown[].score', without_score=2)


def health(*functions, sha='a' * 40):
    return {'generatedAt': iso(0), 'windowHours': 24, 'gitSha': sha, 'functions': list(functions)}


class Board:
    """GitHub's issues as the real API keeps them, enough to run several checks in a row."""

    def __init__(self):
        self.issues, self.comments, self.now, self.newest_first = [], [], NOW, False

    def call(self, method, path, body=None):
        if method == 'GET':   # GitHub lists the newest first; most tests have one issue and do not care
            return [dict(i) for i in (self.issues[::-1] if self.newest_first else self.issues)]
        if path == '/labels':
            return {}
        if method == 'POST' and path == '/issues':
            issue = {'number': len(self.issues) + 1, 'state': 'open', 'closed_at': None, **body}
            self.issues.append(issue)
            return issue
        number = int(path.split('/')[2])
        if path.endswith('/comments'):
            self.comments.append((number, body['body']))
            return {}
        issue = self.issues[number - 1]
        issue.update(body)
        if 'state' in body:
            issue['closed_at'] = iso(0, self.now) if body['state'] == 'closed' else None
        return issue

    def ensure_label(self, *args):
        pass

    def check(self, *functions, now=None, deployed_at='', sha='a' * 40):
        """One run of the watch. Returns the (action, issue) pairs it took."""
        self.now = now or NOW
        actions = watch.plan(health(*functions, sha=sha), self.call('GET', ''), self.now, deployed_at, 'https://example/run/1')
        taken = [(a, n) for a, n, _ in actions]
        with contextlib.redirect_stdout(io.StringIO()):
            watch.apply(self, actions)
        return taken


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        self.board = Board()

    def test_nothing_wrong_does_nothing(self):
        self.assertEqual(self.board.check(quiet()), [])

    def test_first_failure_opens_one_issue_and_the_same_failure_is_not_reported_again(self):
        f = function(**GRADING)
        self.assertEqual(self.board.check(f), [('create', None)])
        self.assertEqual(self.board.check(f), [])
        self.assertEqual(len(self.board.issues), 1)
        issue = self.board.issues[0]
        self.assertEqual(issue['title'], '作业批改连续失败：AI 返回的内容格式不对（12-22 13:20 起）')
        self.assertEqual(issue['labels'], ['feature-failure'])
        self.assertTrue(issue['body'].startswith('@AlexAnys 功能连续失败，还在失败（北京时间 12-22 14:00 检查）'))
        self.assertIn('**作业批改**：北京时间 12-22 13:20 到 12-22 13:50，3 份作业自动重批 3 次都没成功。', issue['body'])
        self.assertIn('AI 返回的内容格式不对（too_small @ rubricBreakdown[].score），4 次', issue['body'])
        self.assertIn('现在还有 2 份没有成绩', issue['body'])

    def test_more_of_the_same_updates_the_issue_quietly(self):
        self.board.check(function())
        self.assertEqual(self.board.check(function(last=5, failures=9)), [('edit', 1)])
        self.assertIn('失败 9 次，影响 3 人。', self.board.issues[0]['body'])
        self.assertEqual(self.board.comments, [])

    def test_ai_service_trouble_in_several_features_is_one_issue(self):
        self.board.check(function(), function(key='buddy', name='学习伙伴'))
        self.assertEqual(self.board.issues[0]['title'], '学生模拟对话、学习伙伴连续失败：AI 服务限流，短时间内请求太多（12-22 13:20 起）')
        self.assertEqual(self.board.check(function(), function(key='buddy', name='学习伙伴'),
                                          function(key='grading', name='作业批改', reason='quota')), [('edit', 1), ('comment', 1)])
        self.assertEqual(len(self.board.issues), 1)
        self.assertIn('作业批改', self.board.comments[0][1])
        self.assertNotIn('学习伙伴', self.board.comments[0][1])

    def test_a_low_balance_asks_the_owner_to_top_up_before_anything_fails(self):
        def low(minutes_ago, now=NOW):
            return function(key='balance', name='AI 账号余额', kind='check', start=minutes_ago, last=minutes_ago, reason='quota', signature='', failures=1, now=now)
        self.assertEqual(self.board.check(low(0)), [('create', None)])
        issue = self.board.issues[0]
        self.assertEqual(issue['title'], 'AI 账号余额不够了（12-22 14:00 起）')
        self.assertTrue(issue['body'].startswith('@AlexAnys AI 账号余额不够了，还没充值（'))
        self.assertIn('剩下的不够用两周了', issue['body'])
        self.assertIn('需要负责人处理：不是代码问题，要给 AI 服务账号充值或换账号。', issue['body'])
        self.assertNotIn('的代码：', issue['body'])
        later = NOW + dt.timedelta(hours=3)
        self.assertEqual(self.board.check(low(0, later), now=later), [('edit', 1)])   # still low: no second call
        # Chat breaks over our own code meanwhile: its own issue, still one to repair, not one that waits for money.
        self.assertEqual(self.board.check(low(0, later), function(reason='code', now=later), now=later), [('create', None)])
        self.assertEqual([watch.read_marker(i)['triage'] for i in self.board.issues], ['account', 'broken'])
        topped_up = later + dt.timedelta(hours=3)
        self.board.check({**quiet('balance', 'AI 账号余额'), 'lastSuccessAt': iso(0, topped_up)}, now=topped_up)
        self.assertEqual([i['state'] for i in self.board.issues], ['closed', 'open'])
        self.assertIn('现在够用了。', self.board.comments[-1][1])

    def test_different_problems_get_their_own_issue(self):
        self.assertEqual(self.board.check(function(), function(**GRADING)), [('create', None), ('create', None)])

    def test_a_new_cause_of_a_tracked_feature_is_a_comment_not_a_second_issue(self):
        self.board.check(function())
        self.assertEqual(self.board.check(function(last=5, reason='format')), [('edit', 1), ('comment', 1)])
        self.assertEqual(len(self.board.issues), 1)

    def test_recovery_is_explained_and_closes_the_issue(self):
        self.board.check(function(**GRADING))
        done = {**GRADING, 'recovered': 5, 'without_score': 0}
        taken = self.board.check(function(**done))
        self.assertEqual(taken, [('edit', 1), ('comment', 1), ('edit', 1)])
        self.assertEqual(self.board.issues[0]['state'], 'closed')
        text = self.board.comments[0][1]
        self.assertTrue(text.startswith('已恢复。'))
        self.assertIn('北京时间 12-22 13:55 起恢复正常', text)
        self.assertNotIn('没有成绩', text)
        self.assertIn('恢复不等于原因已经修好', text)
        self.assertIn('检查时已经恢复', self.board.issues[0]['body'])
        self.assertEqual(self.board.check(function(**done)), [])

    def test_grading_that_works_again_stays_open_while_work_has_no_score(self):
        part = {**GRADING, 'recovered': 5}
        self.assertEqual(self.board.check(function(**part)), [('create', None)])
        self.assertEqual(self.board.issues[0]['state'], 'open')
        self.assertTrue(self.board.issues[0]['body'].startswith('@AlexAnys 功能连续失败，已经恢复，但还有作业没有成绩'))
        self.assertEqual(self.board.check(function(**part)), [])
        self.board.check(function(**{**part, 'without_score': 0}))
        self.assertEqual(self.board.issues[0]['state'], 'closed')

    def test_grading_stays_open_for_work_that_failed_days_ago_and_still_has_no_score(self):
        self.board.check(function(**GRADING))
        for days, ungraded in ((2, 2), (3, 1)):   # out of the 24-hour window, other work was graded since
            self.board.check({**quiet('grading', '作业批改'), 'ungraded': ungraded})
            self.assertEqual(self.board.issues[0]['state'], 'open', days)
        self.board.check({**function(**{**GRADING, 'recovered': 5, 'without_score': 0}), 'ungraded': 1})
        self.assertEqual(self.board.issues[0]['state'], 'open')
        later = NOW + dt.timedelta(days=4)
        self.board.check({**quiet('grading', '作业批改'), 'lastSuccessAt': iso(5, later), 'ungraded': 0}, now=later)
        self.assertEqual(self.board.issues[0]['state'], 'closed')

    def test_the_same_failures_filed_under_another_problem_are_not_reported_again(self):
        # Older failures leave the 24-hour window and the most frequent cause changes; nothing new happened.
        self.board.check(function())
        self.board.check(function(recovered=5))
        self.assertEqual(self.board.check(function(recovered=5, reason='format')), [])
        self.board.call('PATCH', '/issues/1', {'state': 'closed'})
        self.assertEqual(self.board.check(function(reason='format')), [])
        self.assertEqual(len(self.board.issues), 1)

    def test_two_causes_taking_turns_do_not_comment_every_time(self):
        self.board.check(function(last=10))
        for last, reason in ((9, 'format'), (8, 'rate_limit'), (7, 'format'), (6, 'rate_limit')):
            self.board.check(function(last=last, reason=reason))
        self.assertEqual(len(self.board.comments), 1)

    def test_a_database_outage_is_one_issue_however_many_endpoints_it_breaks(self):
        broken = [function(key=f'feature:{n}', name=n, kind='page', reason='database', signature='P1001') for n in ('课程管理', '发布任务', '学生交卷', '我的成绩')]
        self.assertEqual(self.board.check(*broken), [('create', None)])
        self.assertTrue(self.board.issues[0]['title'].startswith('课程管理、发布任务、学生交卷等连续失败：数据库报错'))

    def test_shared_issue_closes_only_when_every_feature_works_again(self):
        self.board.check(function(), function(key='buddy', name='学习伙伴'))
        self.assertEqual(self.board.check(function(recovered=5), function(key='buddy', name='学习伙伴')), [('edit', 1)])   # nobody is notified
        self.assertEqual(self.board.check(function(recovered=5), function(key='buddy', name='学习伙伴')), [])
        self.board.check(function(recovered=5), function(key='buddy', name='学习伙伴', recovered=4))
        self.assertEqual(self.board.issues[0]['state'], 'closed')

    def test_a_feature_that_worked_again_does_not_hold_the_issue_open_when_nobody_uses_it_later(self):
        buddy = dict(key='buddy', name='学习伙伴')
        self.board.check(function(), function(**buddy))
        self.board.check(function(recovered=5), function(**buddy))            # chat works again, buddy does not
        later = NOW + dt.timedelta(days=2)
        self.board.check(function(**buddy, now=later), now=later)              # nobody used chat since
        self.board.check(function(**buddy, recovered=5, now=later), now=later)
        self.assertEqual(self.board.issues[0]['state'], 'closed')
        self.assertIn('学生模拟对话', self.board.comments[-1][1])

    def test_recovery_seen_while_nothing_fails_is_kept_too(self):
        buddy = dict(key='buddy', name='学习伙伴')
        self.board.check(function(), function(**buddy))
        text = self.board.issues[0]['body'].split('<!-- feature-watch')[0]
        second, third = NOW + dt.timedelta(days=2), NOW + dt.timedelta(days=4)
        unused = {'lastSuccessAt': None}
        self.assertEqual(self.board.check({**quiet(), 'lastSuccessAt': iso(5, second)}, {**quiet(**buddy), **unused}, now=second), [('edit', 1)])
        self.assertEqual(self.board.issues[0]['body'].split('<!-- feature-watch')[0], text)
        self.board.check({**quiet(), **unused}, {**quiet(**buddy), 'lastSuccessAt': iso(5, third)}, now=third)
        self.assertEqual(self.board.issues[0]['state'], 'closed')

    def test_an_endpoint_that_still_fails_now_and_then_is_not_quiet_yet(self):
        submit = dict(key='api:/api/submissions', name='学生交卷', kind='api')
        self.board.check(function(**submit))
        once = lambda now, minutes: {**quiet(**submit_quiet), 'lastSuccessAt': None, 'lastFailureAt': iso(minutes, now)}  # noqa: E731
        submit_quiet = {k: submit[k] for k in ('key', 'name')}
        second = NOW + dt.timedelta(hours=25)
        self.assertEqual(self.board.check(once(second, 120), now=second), [('edit', 1)])   # one more, two hours ago
        self.assertEqual(self.board.check(once(second, 120), now=second), [])
        self.assertEqual(self.board.issues[0]['state'], 'open')
        third = second + dt.timedelta(hours=22, minutes=5)
        self.board.check(now=third)
        self.assertEqual(self.board.issues[0]['state'], 'closed')
        self.assertIn('最近一次失败是北京时间 12-23 13:00', self.board.comments[-1][1])

    def test_one_success_between_failures_is_no_recovery_even_a_day_later(self):
        self.board.check(function())
        later = NOW + dt.timedelta(hours=25)
        seen = lambda now, ok, failed: {**quiet(), 'lastSuccessAt': iso(ok, now), 'lastFailureAt': iso(failed, now)}  # noqa: E731
        self.board.check(seen(later, 60, 30), now=later)
        soon = later + dt.timedelta(hours=1)
        self.board.check(seen(soon, 5, 90), now=soon)      # it answered again, but only an hour and a half ago it did not
        self.assertEqual(self.board.issues[0]['state'], 'open')
        after = later + dt.timedelta(hours=2)
        self.board.check(seen(after, 5, 150), now=after)
        self.assertEqual(self.board.issues[0]['state'], 'closed')

    def test_only_what_fails_now_holds_a_reopened_issue_open(self):
        buddy = dict(key='buddy', name='学习伙伴')
        self.board.check(function(), function(**buddy))
        self.board.check(function(recovered=5), function(**buddy, recovered=5))
        soon = NOW + dt.timedelta(days=3)
        self.board.check(function(now=soon), now=soon)                         # reopened for chat alone
        self.board.check(function(recovered=5, now=soon), now=soon)
        self.assertEqual(self.board.issues[0]['state'], 'closed')
        self.assertNotIn('学习伙伴', self.board.comments[-1][1])
        self.board.check(function(now=soon + dt.timedelta(days=1)), now=soon + dt.timedelta(days=1))
        third = soon + dt.timedelta(days=1)
        self.board.check(function(recovered=5, now=third), function(**buddy, now=third), now=third)
        self.assertIn('情况有变化', self.board.comments[-1][1])                 # it is news again
        self.assertEqual(self.board.issues[0]['state'], 'open')

    def test_a_feature_stays_with_its_own_issue_when_another_issue_that_once_told_it_reopens(self):
        # 2026-12-23: grading was followed by two issues at once. Its own issue was open; the AI service issue, which
        # had told grading days before, was reopened for chat alone. GitHub lists the newest issue first, the next
        # grading failure was filed there, and grading's own issue stopped being brought up to date.
        self.board.newest_first = True
        code = dict(key='grading', name='作业批改', kind='job', unit='份作业', reason='code', signature='TypeError', without_score=0)
        limited = dict(key='grading', name='作业批改', kind='job', unit='份作业', without_score=0)
        day = [NOW + dt.timedelta(days=n) for n in range(5)]
        self.board.check(function(**code))                                                             # 1: grading, our own error
        self.board.check(function(**code, recovered=5))
        self.board.check(function(now=day[1]), function(**limited, now=day[1]), now=day[1])            # 2: the AI service, chat and grading
        self.board.check(function(recovered=5, now=day[1]), function(**limited, recovered=5, now=day[1]), now=day[1])
        self.assertEqual([(i['number'], i['state'], watch.read_marker(i)['key']) for i in self.board.issues],
                         [(1, 'closed', 'grading'), (2, 'closed', 'ai-service')])
        self.board.check(function(**code, now=day[2]), now=day[2])                                     # grading breaks again: 1 reopens
        again = function(**code, start=24 * 60 + 40, last=24 * 60 + 10, now=day[3])
        self.board.check(function(now=day[3]), again, now=day[3])                                      # chat is limited again: 2 reopens
        self.assertEqual([i['state'] for i in self.board.issues], ['open', 'open'])
        self.assertEqual(watch.read_marker(self.board.issues[1])['functions']['grading']['over'], 'before')

        newer = function(**code, start=24 * 60 + 40, last=5, failures=6, now=day[3])
        self.assertEqual(self.board.check(function(now=day[3]), newer, now=day[3]), [('edit', 1)])
        self.assertEqual(watch.read_marker(self.board.issues[0])['functions']['grading']['last'], newer['incident']['lastFailureAt'])
        self.assertEqual(watch.read_marker(self.board.issues[1])['functions']['grading']['over'], 'before')
        self.assertEqual(len(self.board.issues), 2)

    def test_a_feature_an_open_issue_told_only_before_it_reopened_gets_its_own_issue(self):
        # The AI service issue is open again for chat alone; grading then breaks for a reason of our own.
        # That is another problem: its own issue, as for any feature no open issue is following.
        limited = dict(key='grading', name='作业批改', kind='job', unit='份作业', without_score=0)
        self.board.check(function(), function(**limited))
        self.board.check(function(recovered=5), function(**limited, recovered=5))
        soon = NOW + dt.timedelta(days=3)
        self.board.check(function(now=soon), now=soon)
        code = function(**{**limited, 'reason': 'code', 'signature': 'TypeError'}, now=soon)
        self.assertEqual(self.board.check(function(now=soon), code, now=soon), [('create', None)])
        self.assertEqual(self.board.check(function(now=soon), code, now=soon), [])
        self.assertEqual(watch.read_marker(self.board.issues[1])['key'], 'grading')
        # For the cause the open issue is about, it joins that issue as before.
        buddy = dict(key='buddy', name='学习伙伴')
        board = Board()
        board.check(function(), function(**buddy))
        board.check(function(recovered=5), function(**buddy, recovered=5))
        board.check(function(now=soon), now=soon)
        self.assertEqual(board.check(function(now=soon), function(**buddy, now=soon), now=soon), [('edit', 1), ('comment', 1)])
        self.assertEqual(len(board.issues), 1)

    def test_recovery_after_the_failures_left_the_24_hour_window(self):
        self.board.check(function())
        later = NOW + dt.timedelta(days=2)
        self.assertEqual(self.board.check(now=later), [])                       # nobody used it: cannot say it works
        used = {**quiet(), 'lastSuccessAt': iso(10, later)}
        self.assertEqual(self.board.check(used, now=later), [('comment', 1), ('edit', 1)])
        self.assertIn('之后已经有成功的记录', self.board.comments[0][1])

    def test_a_failing_endpoint_is_over_after_a_quiet_day(self):
        api = dict(key='feature:submit', name='学生交卷', kind='page', reason='code', signature='TypeError', routes=['/api/submissions', 'page:quiz', '/sim/[id]'])
        self.board.check(function(**api))
        self.assertIn('app/api/submissions/route.ts、页面在浏览器里出错，功能 quiz（页面地址见 lib/features/catalog.ts）、页面 /sim/[id]', self.board.issues[0]['body'])
        self.assertNotIn('出错的位置', self.board.issues[0]['body'])
        self.assertEqual(self.board.check(now=NOW + dt.timedelta(hours=20)), [])  # e.g. the app was redeployed
        self.board.check(now=NOW + dt.timedelta(hours=25))
        self.assertEqual(self.board.issues[0]['state'], 'closed')
        self.assertIn('之后 24 小时没有再连续失败', self.board.comments[0][1])

    def test_the_place_in_the_code_is_given_to_whoever_repairs_it(self):
        broken = function(key='feature:submit', name='学生交卷', kind='page', reason='code', signature='TypeError', routes=['/api/submissions'])
        broken['incident']['places'] = ['chunks/6149.js:404:40892']
        self.board.check(broken)
        self.assertIn('学生交卷出错的位置（这一版构建产物里的文件和行列，对回源码的办法见 `.github/feature-fix.md`）：`chunks/6149.js:404:40892`', self.board.issues[0]['body'])

    def test_issues_filed_by_the_first_version_under_an_endpoint_still_close(self):
        self.board.check(function(key='api:/api/submissions', name='学生交卷', kind='api', reason='code', signature='TypeError'))
        self.board.check(now=NOW + dt.timedelta(hours=25))
        self.assertEqual(self.board.issues[0]['state'], 'closed')

    def test_new_failures_within_a_week_reopen_the_same_issue(self):
        self.board.check(function())
        self.board.check(function(recovered=5))
        soon = NOW + dt.timedelta(days=3)
        self.assertEqual(self.board.check(function(now=soon), now=soon), [('edit', 1), ('comment', 1)])
        self.assertEqual((len(self.board.issues), self.board.issues[0]['state']), (1, 'open'))
        self.assertIn('又出现了，重新打开', self.board.comments[-1][1])

    def test_after_a_week_it_is_a_new_issue(self):
        self.board.check(function())
        self.board.check(function(recovered=5))
        late = NOW + dt.timedelta(days=8)
        self.assertEqual(self.board.check(function(now=late), now=late), [('create', None)])

    def test_an_issue_a_person_closed_stays_closed_until_it_fails_again(self):
        self.board.check(function())
        self.board.call('PATCH', '/issues/1', {'state': 'closed'})
        self.assertEqual(self.board.check(function()), [])
        self.board.check(function(last=2))
        self.assertEqual(self.board.issues[0]['state'], 'open')

    def test_failures_that_ended_between_two_checks_leave_a_closed_record_without_a_mention(self):
        self.assertEqual(self.board.check(function(recovered=5)), [('create', None)])
        self.assertEqual(self.board.issues[0]['state'], 'closed')
        self.assertNotIn('@AlexAnys', self.board.issues[0]['body'])
        self.assertIn('不用处理', self.board.issues[0]['body'])
        self.assertEqual(self.board.check(function(recovered=5)), [])


class StatsTests(unittest.TestCase):
    WRONG = dict(key='feature:stats', name='统计数字', kind='check', unit='处', reason='stats_wrong', signature='STATS_TASK_SCORES', routes=['check:stats'])

    def test_wrong_numbers_are_told_in_words_and_closed_when_they_match_again(self):
        board = Board()
        self.assertEqual(board.check(function(**self.WRONG, failures=1)), [('create', None)])
        issue = board.issues[0]
        self.assertEqual(issue['title'], '统计数字对不上（12-22 13:20 起）')
        self.assertTrue(issue['body'].startswith('@AlexAnys 统计数字对不上，还没好（北京时间 12-22 14:00 检查）'))
        self.assertIn('自动对账 1 次对不上', issue['body'])
        self.assertIn('统计数字和数据库里重算的对不上（老师仪表盘和任务页的均分、有成绩人数、低于 60% 的人数）', issue['body'])
        self.assertIn('lib/metrics/scores.ts', issue['body'])
        board.check(function(**self.WRONG, failures=1, recovered=1))
        self.assertEqual(board.issues[0]['state'], 'closed')

    def test_a_quiet_day_is_no_proof_that_the_numbers_are_right(self):
        board = Board()
        board.check(function(**self.WRONG, failures=1))
        later = NOW + dt.timedelta(days=2)
        self.assertEqual(board.check(now=later), [])                       # the check could not run
        self.assertEqual(board.issues[0]['state'], 'open')
        right = {**quiet(key='feature:stats', name='统计数字'), 'lastSuccessAt': iso(5, later)}
        self.assertEqual(board.check(right, now=later), [('comment', 1), ('edit', 1)])
        self.assertIn('之后自动对账已经对上了', board.comments[-1][1])
        self.assertEqual(board.issues[0]['state'], 'closed')

    def test_a_check_that_crashes_is_not_called_a_wrong_number(self):
        board = Board()
        board.check(function(**{**self.WRONG, 'reason': 'code', 'signature': 'TypeError'}, failures=1))
        self.assertEqual(board.issues[0]['title'], '统计数字连续失败：网站程序出错（12-22 13:20 起）')
        self.assertIn('自动对账 1 次算不出来', board.issues[0]['body'])


class TriageTests(unittest.TestCase):
    """Who acts next: the owner, nobody, a repair, or a decision about the design."""

    def nature(self, issue):
        return watch.read_marker(issue)['triage']

    def test_account_upstream_and_broken(self):
        for reason, nature in (('quota', 'account'), ('timeout', 'upstream'), ('format', 'broken')):
            board = Board()
            board.check(function(reason=reason))
            self.assertEqual(self.nature(board.issues[0]), nature)
        self.assertIn('像是功能坏了', board.issues[0]['body'])

    def test_going_wrong_in_a_third_release_within_two_weeks_is_a_design_question(self):
        board = Board()
        for day in (0, 4, 8):
            now, sha = NOW + dt.timedelta(days=day), str(day) * 40
            board.check(function(**GRADING, now=now), now=now, sha=sha)
            self.assertEqual(self.nature(board.issues[-1]), 'design' if day == 8 else 'broken')
            board.check(function(**{**GRADING, 'without_score': 0}, recovered=5, now=now), now=now, sha=sha)
        text = board.issues[-1]['body']
        self.assertIn('近 14 天换了 3 个版本都出过事，像是设计的问题', text)
        self.assertIn('再由负责人定留、改还是去掉', text)

    def test_the_same_bug_nobody_fixed_yet_stays_a_repair(self):
        board = Board()
        for day in (0, 2, 4, 6):
            now = NOW + dt.timedelta(days=day)
            board.check(function(**GRADING, now=now), now=now)
            self.assertEqual(self.nature(board.issues[-1]), 'broken')
            board.check(function(**{**GRADING, 'without_score': 0}, recovered=5, now=now), now=now)

    def test_going_on_for_days_is_one_time(self):
        board = Board()
        for hours in range(0, 24 * 5, 6):   # the 24-hour window slides, so the start moves too
            now = NOW + dt.timedelta(hours=hours)
            board.check(function(**GRADING, start=min(24 * 60 - 1, 40 + hours * 60), now=now), now=now, sha=f'{hours:040d}')
        self.assertEqual(len(board.issues), 1)
        self.assertEqual(self.nature(board.issues[0]), 'broken')
        self.assertEqual(len(watch.read_marker(board.issues[0])['functions']['grading']['episodes']), 1)

    def test_the_ai_service_failing_often_says_nothing_about_our_design(self):
        board = Board()
        for day in (0, 3, 6, 9):
            now = NOW + dt.timedelta(days=day)
            board.check(function(now=now), now=now)
            self.assertEqual(self.nature(board.issues[-1]), 'upstream')
            board.check(function(recovered=5, now=now), now=now)

    def test_times_long_ago_do_not_count(self):
        board = Board()
        for day in (0, 9, 18):
            now, sha = NOW + dt.timedelta(days=day), f'{day:040d}'
            board.check(function(**GRADING, now=now), now=now, sha=sha)
            self.assertEqual(self.nature(board.issues[-1]), 'broken')
            board.check(function(**{**GRADING, 'without_score': 0}, recovered=5, now=now), now=now, sha=sha)


class AdviceTests(unittest.TestCase):
    def test_a_recent_release_is_suspected_first(self):
        text = watch.verdict([function(**GRADING)], iso(52))
        self.assertEqual(text, '上一次上线后 12 分钟开始失败，先看那次改动。')

    def test_an_old_release_is_not(self):
        self.assertIn('需要看代码', watch.verdict([function(**GRADING)], iso(5 * 1440)))
        self.assertIn('不像代码问题', watch.verdict([function()], iso(5 * 1440)))
        self.assertIn('不像代码问题', watch.verdict([function()], ''))

    def test_money_and_keys_need_the_owner(self):
        self.assertIn('需要负责人处理', watch.verdict([function(reason='quota')], iso(52)))


class ContractTests(unittest.TestCase):
    """The script and the app must agree, or an issue would lose its cause or point nowhere."""
    SERVICE = (ROOT / 'lib/services/feature-health.service.ts').read_text()

    def test_every_reason_the_app_reports_has_words(self):
        union = re.search(r'export type FailureReason =(.*?);', self.SERVICE, re.S).group(1)
        shared = re.search(r'export type GradingFailureReason = (.*?);', (ROOT / 'lib/services/usage-report.service.ts').read_text()).group(1)
        reasons = set(re.findall(r'"(\w+)"', union + shared))
        self.assertGreater(len(reasons), 10)
        self.assertEqual(reasons, set(watch.REASON))

    def test_every_watched_feature_has_code_pointers_that_exist(self):
        watched = re.search(r'WATCHED_FUNCTIONS.*?\n\];', self.SERVICE, re.S).group(0)
        self.assertEqual(set(re.findall(r'\{ key: "(\w+)"', watched)), set(watch.CODE))
        for paths in watch.CODE.values():
            for path in paths.split('、'):
                self.assertTrue((ROOT / path).exists(), path)

    def test_the_app_and_the_script_agree_on_who_acts_next(self):
        nature = re.search(r'function natureOf.*?\n\}', self.SERVICE, re.S).group(0)
        account, upstream = (set(re.findall(r'"(\w+)"', line)) for line in nature.split('\n')[1:3])
        self.assertEqual(account, set(watch.NEEDS_OWNER) | {'account'})
        self.assertEqual(upstream, watch.UPSTREAM | {'upstream', 'ours'})
        trouble = (ROOT / 'lib/services/feature-trouble.service.ts').read_text()
        self.assertIn(f'DESIGN_INCIDENTS = {watch.DESIGN_INCIDENTS};', trouble)

    def test_every_statistic_checked_has_the_same_words(self):
        block = re.search(r'STATS_METRICS = \{(.*?)\}', (ROOT / 'lib/services/stats-check.service.ts').read_text(), re.S).group(1)
        self.assertEqual(dict(re.findall(r'(\w+): "([^"]+)"', block)), watch.STATS)

    def test_the_admin_page_uses_the_same_words(self):
        block = re.search(r'const REASON.*?\};', (ROOT / 'app/admin/usage/page.tsx').read_text(), re.S).group(0)
        self.assertEqual(dict(re.findall(r'(\w+): "([^"]+)"', block)), watch.REASON)


class FakeServices(BaseHTTPRequestHandler):
    """The app's health endpoint and GitHub's API on one local port."""

    def log_message(self, *args):
        pass

    def reply(self, payload, status=200):
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == '/api/cron/feature-health':
            good = self.headers.get('x-cron-token') == 'tok'
            return self.reply({'success': True, 'data': self.server.health} if good else {'success': False, 'error': {'code': 'UNAUTHORIZED'}}, 200 if good else 401)
        query = parse_qs(url.query)
        self.server.queries.append(query)
        self.reply([i for i in self.server.board.call('GET', url.path) if i['state'] == query['state'][0]])

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        path = self.path[len('/repos/o/r'):]
        if path == '/labels':
            return self.reply({'message': 'already_exists'}, 422)
        self.reply(self.server.board.call(self.command, path, body))

    do_PATCH = do_POST


class CommandLineTests(unittest.TestCase):
    def test_from_the_server_script_to_the_issue(self):
        server = HTTPServer(('127.0.0.1', 0), FakeServices)
        server.board, server.queries = Board(), []
        now = dt.datetime.now(dt.timezone.utc)
        server.board.now = now
        server.health = health(function(now=now))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / '.env').write_text('OTHER=1\nCRON_TOKEN="tok"\n')
            (root / 'last-deployed-at').write_text('2026-12-01T00:00:00Z\n')
            got = subprocess.run([sys.executable, str(ROOT / 'scripts/ops/feature-health.py'), str(root), 'production', '--port', str(server.server_port)],
                                 capture_output=True, text=True, timeout=30)
            self.assertEqual(got.returncode, 0, got.stderr)
            self.assertEqual(json.loads(got.stdout)['deployedAt'], '2026-12-01T00:00:00Z')
            (root / 'health.json').write_text(got.stdout)
            env = dict(os.environ, GITHUB_REPOSITORY='o/r', GH_TOKEN='t', GITHUB_API_URL=f'http://127.0.0.1:{server.server_port}')
            command = [sys.executable, str(SCRIPTS / 'feature_watch_notify.py'), '--health', str(root / 'health.json'), '--run-url', 'u']
            outputs = [subprocess.run(command, capture_output=True, text=True, timeout=30, env=env) for _ in range(2)]
        self.assertEqual([o.returncode for o in outputs], [0, 0], outputs[0].stderr)
        self.assertEqual([o.stdout.splitlines() for o in outputs], [[done, '作业批改，最近 24 小时：没有记录'] for done in ('opened issue #1', 'nothing new to report')])
        self.assertEqual({q['labels'][0] for q in server.queries}, {'feature-failure'})
        self.assertEqual([q['state'][0] for q in server.queries[:2]], ['open', 'closed'])

    def test_the_log_says_how_grading_went_also_when_nothing_failed(self):
        done = {**quiet('grading', '作业批改'), 'model': 'deepseek-flash'}
        self.assertEqual(watch.grading_line([quiet(), done]), '作业批改，最近 24 小时：有批成的，没有失败的，最后一次成功记的模型是 deepseek-flash')
        failed = {**done, 'lastSuccessAt': None, 'lastFailureAt': iso(5), 'model': None}
        self.assertEqual(watch.grading_line([failed]), '作业批改，最近 24 小时：没有批成的，有失败的，最后一次成功记的模型是 （没有记录）')
        self.assertEqual(watch.grading_line([quiet()]), '作业批改，最近 24 小时：没有记录')

    def test_an_open_issue_is_never_lost_among_many(self):
        asked = []

        class Many:
            def call(self, method, path):
                query = {k: v[0] for k, v in parse_qs(urlparse(path).query).items()}
                asked.append((query['state'], query.get('page')))
                count = {'1': 100, '2': 100, '3': 0}[query['page']] if query['state'] == 'open' else 1
                return [{'number': len(asked) * 1000 + i, **({'pull_request': {}} if i == 5 else {})} for i in range(count)]

        self.assertEqual(len(watch.tracked_issues(Many())), 199)
        self.assertEqual(asked, [('open', '1'), ('open', '2'), ('open', '3'), ('closed', None)])


class WorkflowTests(unittest.TestCase):
    TEXT = (ROOT / '.github/workflows/production-watch.yml').read_text()

    def test_the_check_runs_after_the_rescue_and_before_the_key_is_removed(self):
        order = [self.TEXT.index(part) for part in ('Check production; rescue it if needed', 'Tell the owner on GitHub',
                                                    'Core features failing in a row', 'Remove the server key')]
        self.assertEqual(order, sorted(order))

    def test_the_result_is_kept_in_a_file_and_not_printed(self):
        step = self.TEXT[self.TEXT.index('Core features failing in a row'):self.TEXT.index('Remove the server key')]
        self.assertIn('> health.json 2> /dev/null', step)
        self.assertNotIn('cat health.json', step)


if __name__ == '__main__':
    unittest.main()

"""Waking Claude to repair a broken feature (.github/scripts/feature_fix_call.py)."""
import contextlib
import datetime as dt
import io
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / '.github/scripts'))
import feature_fix_call as fix  # noqa: E402

NOW = dt.datetime(2026, 12, 22, 6, 0, tzinfo=dt.timezone.utc)
BOT = {'login': 'github-actions[bot]'}
OLD, NEW = 'a' * 40, 'b' * 40


def ago(**delta):
    return (NOW - dt.timedelta(**delta)).isoformat(timespec='seconds')


def issue(number=1, triage='broken', failed=None, user=BOT, state='open'):
    marker = {'key': 'feature:submit', 'triage': triage, 'functions': {'feature:submit': {'name': '学生交卷', 'last': failed or ago(minutes=10), 'reasons': ['code']}}}
    return {'number': number, 'state': state, 'user': user, 'comments': 1, 'updated_at': ago(minutes=5), 'body': f'x\n<!-- feature-watch {json.dumps(marker)} -->'}


def call(attempt=1, sha=OLD, **delta):
    return {'at': ago(**delta), 'sha': sha, 'attempt': attempt}


def decide(issues, calls=None, sha=OLD):
    decision = fix.decide(issues, calls or {}, sha, NOW)
    return decision and (decision[0], decision[1]['number'], decision[3])


class DecideTests(unittest.TestCase):
    def test_a_broken_feature_and_a_design_question_are_called_for(self):
        self.assertEqual(decide([issue()]), ('call', 1, 1))
        self.assertEqual(decide([issue(triage='design')]), ('call', 1, 1))

    def test_account_and_ai_service_trouble_are_not(self):
        self.assertIsNone(decide([issue(triage='account'), issue(2, triage='upstream')]))

    def test_closed_issues_and_issues_written_by_anyone_else_do_not_count(self):
        self.assertIsNone(decide([issue(state='closed'), issue(2, user={'login': 'stranger'}), issue(3, user={'login': 'AlexAnys'})]))

    def test_the_same_issue_is_not_called_for_again_while_the_repair_has_not_shipped(self):
        self.assertIsNone(decide([issue()], {1: [call(days=3)]}, sha=OLD))

    def test_a_second_call_only_after_a_newer_version_failed_again(self):
        self.assertEqual(decide([issue()], {1: [call(days=3)]}, sha=NEW), ('call', 1, 2))
        self.assertIsNone(decide([issue(failed=ago(days=4))], {1: [call(days=3)]}, sha=NEW))   # nothing failed since
        self.assertIsNone(decide([issue()], {1: [call(hours=5)]}, sha=NEW))                    # give it a day

    def test_after_two_calls_the_owner_decides_and_is_told_once(self):
        calls = [call(days=6), call(2, sha=NEW, days=3)]
        self.assertEqual(decide([issue()], {1: calls}, sha='c' * 40), ('give-up', 1, 2))
        self.assertIsNone(decide([issue()], {1: calls + [{'at': ago(days=1), 'sha': 'c' * 40, 'gaveUp': True}]}, sha='d' * 40))

    def test_one_call_every_two_hours_and_three_a_day_over_all_issues(self):
        issues = [issue(9)]
        self.assertIsNone(decide(issues, {1: [call(hours=1)]}))
        self.assertEqual(decide(issues, {1: [call(hours=3)]}), ('call', 9, 1))
        self.assertIsNone(decide(issues, {1: [call(hours=3)], 2: [call(hours=8)], 3: [call(hours=20)]}))
        self.assertEqual(decide(issues, {1: [call(hours=3)], 2: [call(hours=8)], 3: [call(hours=30)]}), ('call', 9, 1))

    def test_a_brake_does_not_stop_the_message_to_the_owner(self):
        calls = {1: [call(days=6), call(2, days=3)], 2: [call(hours=1)]}
        self.assertEqual(decide([issue()], calls, sha=NEW), ('give-up', 1, 2))


class Board:
    def __init__(self, *issues):
        self.issues, self.comments = list(issues), {i['number']: [] for i in issues}

    def call(self, method, path, body=None):
        found = re.match(r'/issues/(\d+)/comments', path)
        if method == 'GET':
            return self.comments[int(found.group(1))] if found else self.issues
        self.comments[int(found.group(1))].append({'user': BOT, 'body': body['body']})
        return {}


class RunTests(unittest.TestCase):
    URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_01Abc/fire'

    def run_once(self, board, env=None, status=200):
        env = {'GITHUB_REPOSITORY': 'o/r', 'GH_TOKEN': 't', 'FEATURE_FIX_FIRE_URL': self.URL, 'FEATURE_FIX_FIRE_TOKEN': 'top-secret'} if env is None else env
        out = io.StringIO()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'health.json'
            path.write_text(json.dumps({'health': {'gitSha': OLD}}))
            with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(sys, 'argv', ['x', '--health', str(path)]), \
                    mock.patch.object(fix, 'GitHub', lambda *a: board), mock.patch.object(fix, 'fire', return_value=status) as fire, contextlib.redirect_stdout(out):
                fix.main()
        return fire, out.getvalue()

    def fresh(self):
        i = issue(7)
        now = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')
        i['updated_at'] = now
        return Board(i)

    def test_calls_once_says_so_and_does_not_call_again(self):
        board = self.fresh()
        fire, out = self.run_once(board)
        fire.assert_called_once_with(self.URL, 'top-secret', 7)
        self.assertIn('已经叫 Claude 来查原因并修', board.comments[7][0]['body'])
        self.assertNotIn('top-secret', out + board.comments[7][0]['body'])
        self.assertNotIn('trig_', out + board.comments[7][0]['body'])
        fire, _ = self.run_once(board)
        fire.assert_not_called()

    def test_a_stranger_cannot_forge_a_call_record(self):
        board = self.fresh()
        board.comments[7].append({'user': {'login': 'stranger'}, 'body': '<!-- feature-fix {"at": "2099-01-01T00:00:00+00:00", "sha": "x", "attempt": 2} -->'})
        fire, _ = self.run_once(board)
        fire.assert_called_once()

    def test_when_waking_fails_nothing_is_claimed_and_the_next_check_tries_again(self):
        board = self.fresh()
        _, out = self.run_once(board, status=503)
        self.assertIn('没叫醒修复任务（HTTP 503）', out)
        self.assertEqual(board.comments[7], [])

    def test_without_the_secrets_nothing_happens(self):
        fire, out = self.run_once(self.fresh(), env={'GH_TOKEN': 't', 'GITHUB_REPOSITORY': 'o/r', 'FEATURE_FIX_FIRE_URL': '', 'FEATURE_FIX_FIRE_TOKEN': ''})
        fire.assert_not_called()
        self.assertIn('not connected yet', out)

    def test_the_token_only_ever_goes_to_anthropic(self):
        for url in ('https://evil.example/v1/claude_code/routines/trig_1/fire', self.URL + '?x=1', 'http://api.anthropic.com/v1/claude_code/routines/trig_1/fire'):
            with self.assertRaises(SystemExit):
                self.run_once(self.fresh(), env={'GH_TOKEN': 't', 'GITHUB_REPOSITORY': 'o/r', 'FEATURE_FIX_FIRE_URL': url, 'FEATURE_FIX_FIRE_TOKEN': 'x'})

    def test_only_the_issue_number_is_sent(self):
        sent = {}

        def urlopen(request, timeout):
            sent.update(body=json.loads(request.data), headers=request.headers)
            return contextlib.nullcontext(mock.Mock(status=200))
        with mock.patch.object(fix.urllib.request, 'urlopen', urlopen):
            self.assertEqual(fix.fire(self.URL, 'tok', 7), 200)
        self.assertEqual(sent['body'], {'text': 'feature-failure issue #7'})
        self.assertEqual(sent['headers']['Authorization'], 'Bearer tok')


class WorkflowTests(unittest.TestCase):
    TEXT = (ROOT / '.github/workflows/production-watch.yml').read_text()

    def test_it_runs_after_the_issue_is_written_and_the_secrets_stay_in_that_step(self):
        self.assertLess(self.TEXT.index('feature_watch_notify.py --health'), self.TEXT.index('feature_fix_call.py --health'))
        for path in (ROOT / '.github/workflows').glob('*.yml'):
            count = path.read_text().count('secrets.FEATURE_FIX_FIRE_')
            self.assertEqual(count, 2 if path.name == 'production-watch.yml' else 0, path.name)

    def test_the_playbook_keeps_the_owner_rules(self):
        text = (ROOT / 'agent_docs/feature-fix.md').read_text()
        for rule in ('github-actions[bot]', 'owner-approved', '合并许可', '先写一个', '联系老师', '不改数据'):
            self.assertIn(rule, text)


if __name__ == '__main__':
    unittest.main()

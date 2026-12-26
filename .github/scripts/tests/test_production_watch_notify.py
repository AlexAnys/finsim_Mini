"""What the production watch writes down (.github/scripts/production_watch_notify.py)."""
import datetime as dt
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import textwrap
import unittest

PATH = Path(__file__).resolve().parents[1] / 'production_watch_notify.py'
spec = importlib.util.spec_from_file_location('production_watch_notify', PATH)
notify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(notify)

NOW = dt.datetime(2026, 12, 20, 5, 30, tzinfo=dt.timezone.utc)
REPORT = '''检查 2026-12-20T05:29:01Z：网站不可用，数据库 unhealthy，磁盘空余 0G，编译引擎 2900MB
开始恢复：正式站不可用
做了：停掉正在跑的试用站编译
做了：重启编译引擎（网站容器不停），内存 2900MB → 78MB
做了：清旧编译缓存，磁盘空余 0G → 25G
结果：已恢复。网站正常，数据库 healthy，磁盘空余 25G，编译引擎 80MB
'''


def issue(minutes_ago, comments=1):
    updated = (NOW - dt.timedelta(minutes=minutes_ago)).isoformat().replace('+00:00', 'Z')
    return {'number': 7, 'updated_at': updated, 'comments': comments, 'body': ''}


class MessageTests(unittest.TestCase):
    def test_rescue_message_is_in_beijing_time_and_lists_what_was_done(self):
        text = notify.message(10, REPORT, NOW, 'https://example/run/1')
        self.assertTrue(text.startswith('正式站出了问题，已自动恢复（北京时间 12-20 13:30）'))
        self.assertIn('- 做了：重启编译引擎（网站容器不停），内存 2900MB → 78MB', text)
        self.assertIn('- 结果：已恢复', text)
        self.assertNotIn('- 检查 ', text)          # the raw check line stays in the full record only
        self.assertIn('<!-- prod-watch code=10 -->', text)

    def test_unreachable_server_says_what_a_person_should_look_at(self):
        text = notify.message(30, '值守没能在服务器上跑完（退出码 255），公网打开正式站也失败。\n', NOW, 'u')
        self.assertIn('连不上服务器', text)
        self.assertIn('阿里云控制台', text)


class DecideTests(unittest.TestCase):
    def test_first_event_opens_an_issue(self):
        self.assertEqual(notify.decide(10, None, None, NOW), ('create', None))

    def test_later_events_comment_on_the_open_issue(self):
        self.assertEqual(notify.decide(20, issue(5), '<!-- prod-watch code=10 -->', NOW), ('comment', 7))

    def test_every_rescue_is_reported(self):
        self.assertEqual(notify.decide(10, issue(5), '<!-- prod-watch code=10 -->', NOW), ('comment', 7))

    def test_same_needs_a_person_state_is_repeated_at_most_hourly(self):
        self.assertEqual(notify.decide(20, issue(15), '<!-- prod-watch code=20 -->', NOW)[0], 'skip')
        self.assertEqual(notify.decide(30, issue(59), '<!-- prod-watch code=30 -->', NOW)[0], 'skip')
        self.assertEqual(notify.decide(20, issue(61), '<!-- prod-watch code=20 -->', NOW), ('comment', 7))

    def test_new_server_events_are_never_held_back(self):
        # They are marked read on the server once this step succeeds, so skipping would lose them.
        self.assertEqual(notify.decide(20, issue(5), '<!-- prod-watch code=20 -->', NOW, server_events=True), ('comment', 7))

    def test_a_human_reply_does_not_silence_the_next_alert(self):
        self.assertEqual(notify.decide(20, issue(5), '收到，我在看', NOW), ('comment', 7))


class RelayTests(unittest.TestCase):
    """A run waits on the environment's timer and starts the next one."""
    TEXT = (PATH.parents[1] / 'workflows/production-watch.yml').read_text()
    RELAY = TEXT[TEXT.index('\n  relay:\n'):]

    def started(self, newest, minutes_ago):
        """What run 5 starts when that is the newest run on main and it began that long ago."""
        began = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=minutes_ago)).strftime('%Y-%m-%dT%H:%M:%SZ')
        with tempfile.TemporaryDirectory() as folder:
            gh, calls = Path(folder, 'gh'), Path(folder, 'calls')
            gh.write_text(f'#!/bin/bash\necho "$*" >> {calls}\n[[ "$*" == *"runs?branch=main&per_page=1"* ]] && echo "{newest} {began}"; exit 0\n')
            gh.chmod(0o755)
            script = textwrap.dedent(self.RELAY.split('        run: |\n', 1)[1])
            subprocess.run(['bash', '-e', '-c', script], check=True, capture_output=True,
                           env={**os.environ, 'PATH': f"{folder}:{os.environ['PATH']}", 'WATCH': 'watch.yml', 'GITHUB_RUN_ID': '5'})
            return calls.read_text().splitlines()[1:]

    def test_the_newest_run_starts_the_next_one_after_a_real_wait(self):
        self.assertEqual(self.started(5, 15), ['api -X POST watch.yml/dispatches -f ref=main'])
        self.assertEqual(self.started(6, 15), [])   # two of them would become two chains
        self.assertEqual(self.started(5, 1), [])    # without the timer in the settings it would go round and round

    def test_the_wait_holds_back_no_other_run(self):
        self.assertNotIn('\nconcurrency:', self.TEXT)
        self.assertNotIn('concurrency:', self.RELAY)
        self.assertIn('  watch:\n    if: github.repository == \'AlexAnys/finsim_Mini\'\n    concurrency:\n'
                      '      group: production-watch\n      cancel-in-progress: false\n', self.TEXT)

    def test_it_leaves_no_deployment_records_and_may_only_start_runs(self):
        self.assertIn('    environment:\n      name: watch-pause\n      deployment: false\n    permissions:\n      actions: write\n    steps:\n', self.RELAY)
        self.assertEqual(self.TEXT.count('actions: write'), 1)
        self.assertNotIn('secrets', self.RELAY)


if __name__ == '__main__':
    unittest.main()

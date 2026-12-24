"""How the production watch tells the owner (.github/scripts/production_watch_notify.py)."""
import datetime as dt
import importlib.util
from pathlib import Path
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
    def test_rescue_message_mentions_the_owner_in_beijing_time_and_lists_what_was_done(self):
        text = notify.message(10, REPORT, NOW, 'https://example/run/1')
        self.assertTrue(text.startswith('@AlexAnys 正式站出了问题，已自动恢复（北京时间 12-20 13:30）'))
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


if __name__ == '__main__':
    unittest.main()

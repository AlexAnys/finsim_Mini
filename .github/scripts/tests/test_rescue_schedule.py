"""The server runs rescue.sh itself every 5 minutes (rescue-cron.sh) and GitHub reports what it did (rescue-report.sh).

2026-12-20: a newly added GitHub scheduled workflow did not fire for hours, so recovery must not depend on it.
"""
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

OPS = Path(__file__).resolve().parents[3] / 'scripts/ops'


class RescueScheduleTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        (self.root / 'current/scripts/ops').mkdir(parents=True)

    def cron(self, code, text, hour_later=False):
        if hour_later:  # pretend the last recorded event was more than an hour ago
            state = self.root / 'rescue-state'
            last_rc, last_at = state.read_text().split()
            state.write_text(f'{last_rc} {int(last_at) - 3601}\n')
        (self.root / 'current/scripts/ops/rescue.sh').write_text(f'echo "{text}"\nexit {code}\n')
        result = subprocess.run(['bash', str(OPS / 'rescue-cron.sh'), str(self.root)], capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)

    def report(self, ack=True, limit=None):
        """Read new events; acknowledge them as the workflow does once the owner has been told."""
        env = dict(os.environ, ROOT=str(self.root))
        if limit:
            env['LIMIT_BYTES'] = str(limit)
        result = subprocess.run(['bash', str(OPS / 'rescue-report.sh')], capture_output=True, text=True, timeout=30, env=env)
        lines = result.stdout.splitlines()
        offsets = [line.split('=', 1)[1] for line in lines if line.startswith('ACK_OFFSET=')]
        if ack and offsets:
            done = subprocess.run(['bash', str(OPS / 'rescue-report.sh'), '--ack', offsets[-1]], env=env, timeout=30)
            self.assertEqual(done.returncode, 0)
        return result.returncode, '\n'.join(line for line in lines if not line.startswith('ACK_OFFSET='))

    def events(self):
        path = self.root / 'rescue-events.log'
        return path.read_text() if path.exists() else ''

    def test_healthy_runs_leave_no_event(self):
        self.cron(0, '正常')
        self.assertEqual(self.events(), '')
        self.assertIn('正常', (self.root / 'rescue-last.log').read_text())
        self.assertEqual(self.report(), (0, ''))

    def test_rescue_and_needs_a_person_are_recorded_and_reported_once(self):
        self.cron(10, '结果：已恢复。')
        self.cron(0, '正常')
        self.cron(20, '需要人处理：安全恢复做完仍不正常。')
        self.assertEqual(self.events().count('=== code='), 2)
        code, out = self.report()
        self.assertEqual(code, 20)                      # the worse of the two
        self.assertIn('结果：已恢复。', out)
        self.assertIn('需要人处理', out)
        self.assertEqual(self.report(), (0, ''))        # nothing new
        self.cron(10, '结果：又恢复了。')
        code, out = self.report()
        self.assertEqual(code, 10)
        self.assertIn('又恢复了', out)
        self.assertNotIn('需要人处理', out)

    def test_events_stay_unreported_until_acknowledged(self):
        # A failed GitHub notification must be retried on the next run, not lost (Codex review on PR 91).
        self.cron(20, '需要人处理：安全恢复做完仍不正常。')
        code, out = self.report(ack=False)
        self.assertEqual(code, 20)
        code, out = self.report()
        self.assertEqual(code, 20)
        self.assertIn('需要人处理', out)
        self.assertEqual(self.report(), (0, ''))

    def test_a_lasting_problem_is_recorded_once_an_hour_not_every_run(self):
        # Codex review on PR 91: Caddy down for an hour must not mention the owner every ten minutes.
        for _ in range(5):
            self.cron(20, '需要人处理：入口打不开。')
        self.assertEqual(self.events().count('=== code=20'), 1)
        self.cron(20, '需要人处理：入口还是打不开。', hour_later=True)
        self.assertEqual(self.events().count('=== code=20'), 2)

    def test_a_new_incident_after_recovery_is_recorded_at_once(self):
        self.cron(20, '需要人处理：第一次。')
        self.cron(0, '正常')
        self.cron(20, '需要人处理：又出事了。')
        self.cron(10, '结果：已恢复。')
        self.assertEqual(self.events().count('=== code='), 3)

    def test_a_backlog_is_reported_in_whole_records_and_nothing_is_dropped(self):
        # Codex review on PR 91: only what fits in the notification may be acknowledged.
        for i in range(6):
            self.cron(20 if i % 2 else 10, f'记录{i}：' + '很长的说明' * 20)
        sizes = []
        seen = ''
        for _ in range(10):
            code, out = self.report(limit=700)
            if not out:
                break
            sizes.append(len(out.encode()))
            seen += out
            body = out.split('== 服务器定时值守记下的情况\n', 1)[1]
            self.assertTrue(body.startswith('=== code='))
        for i in range(6):
            self.assertEqual(seen.count(f'记录{i}：'), 1, i)
        self.assertGreater(len(sizes), 1)

    def test_a_replaced_log_is_read_from_the_start(self):
        self.cron(20, '需要人处理：很长的一段记录' * 5)
        self.report()
        (self.root / 'rescue-events.log').write_text('')
        self.cron(10, '结果：已恢复。')
        code, out = self.report()
        self.assertEqual(code, 10)
        self.assertIn('已恢复', out)

    def test_a_rescue_that_never_ends_is_stopped_with_everything_it_started_and_reported(self):
        # 2026-12-23: a rescue waiting on a Docker engine that never answered kept its locks; later runs said
        # "another rescue is running" and left with 0, so nobody was told and deploys waited on the lock.
        lock = self.root / 'rescue.lock'
        (self.root / 'current/scripts/ops/rescue.sh').write_text(
            f'exec 6>"{lock}"; flock -n 6 || {{ echo "另一次值守正在运行，这次不动"; exit 0; }}\n'
            'echo "做了：清旧编译缓存"\n'
            f'timeout 300 sleep 300 & echo $! > "{self.root}/child"; wait\n')   # under its own timeout: another process group
        self.addCleanup(lambda: subprocess.run(['pkill', '-KILL', '-F', str(self.root / 'child')], capture_output=True))
        env = dict(os.environ, RESCUE_LIMIT_SECONDS='2')
        before = set(self.leftovers())
        result = subprocess.run(['bash', str(OPS / 'rescue-cron.sh'), str(self.root)], capture_output=True, text=True, timeout=40, env=env)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.events().count('=== code=20'), 1)
        self.assertIn('做了：清旧编译缓存', self.events())           # where it had got to
        self.assertIn('需要人处理：值守', self.events())
        self.assertIn('强行停止', self.events())
        self.assertNotEqual(subprocess.run(['pkill', '-0', '-F', str(self.root / 'child')], capture_output=True).returncode, 0)   # nothing left running
        self.assertEqual(subprocess.run(['flock', '-n', str(lock), 'true']).returncode, 0)                                      # and the lock is free
        self.assertEqual(set(self.leftovers()) - before, set())
        self.assertIn('强行停止', (self.root / 'rescue-last.log').read_text())

    @staticmethod
    def leftovers():
        return [*Path('/run/lock').glob('finsim-rescue-run.*'), *Path(tempfile.gettempdir()).glob('finsim-rescue-run.*')]

    def test_rescues_even_with_nowhere_to_keep_its_output(self):
        tools = self.root / 'no-mktemp'
        tools.mkdir()
        (tools / 'mktemp').write_text('#!/bin/sh\nexit 1\n')
        (tools / 'mktemp').chmod(0o755)
        env = dict(os.environ, PATH=f"{tools}:{os.environ['PATH']}")
        script = self.root / 'current/scripts/ops/rescue.sh'
        script.write_text(f'touch "{self.root}/ran"\nexit 20\n')
        subprocess.run(['bash', str(OPS / 'rescue-cron.sh'), str(self.root)], capture_output=True, text=True, timeout=40, env=env)
        self.assertTrue((self.root / 'ran').exists())
        self.assertEqual(self.events().count('=== code=20'), 1)
        self.assertTrue(Path('/dev/null').is_char_device())

    def test_stepping_aside_for_a_running_rescue_is_not_an_event(self):
        self.cron(0, '另一次值守正在运行，这次不动')
        self.assertEqual(self.events(), '')

    def test_the_total_limit_covers_every_step_of_a_rescue(self):
        # The limit is a backstop: longer than all the waits rescue.sh may add up to, each of which has its own limit.
        limit = int(re.search(r'RESCUE_LIMIT_SECONDS:-(\d+)', (OPS / 'rescue-cron.sh').read_text()).group(1))
        rescue = (OPS / 'rescue.sh').read_text()
        cleanup = int(re.search(r'limited (\d+) bash "\$ROOT/current/scripts/ops/docker-cleanup.sh"', rescue).group(1))
        locks = sum(int(n) for n in re.findall(r'flock -w (\d+)', rescue))
        step = int(re.search(r'STEP_SECONDS:-(\d+)', rescue).group(1))
        self.assertGreater(limit, cleanup + locks + 3 * step + 900)


class InstallScheduleTests(unittest.TestCase):
    def install(self, environment):
        temp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, temp)
        root = temp / ('opt/finsim-staging' if environment == 'staging' else 'opt/finsim')
        root.mkdir(parents=True)
        (temp / 'etc/cron.d').mkdir(parents=True)
        (temp / 'etc/logrotate.d').mkdir(parents=True)
        script = (OPS / 'install-schedule.sh').read_text().replace('/opt/finsim', str(temp / 'opt/finsim')).replace('/etc/', f'{temp}/etc/')
        (temp / 'install.sh').write_text(script)
        result = subprocess.run(['bash', str(temp / 'install.sh'), str(root), environment], capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr)
        return (temp / f'etc/cron.d/finsim-{environment}').read_text(), str(root)

    def test_production_server_checks_itself_every_five_minutes(self):
        cron, root = self.install('production')
        self.assertIn(f'*/5 * * * * root bash {root}/current/scripts/ops/rescue-cron.sh {root}\n', cron)
        self.assertIn('RESTART_ENGINE_WHEN_BIG=1', cron)

    def test_staging_has_no_rescue(self):
        cron, _ = self.install('staging')
        self.assertNotIn('rescue', cron)


if __name__ == '__main__':
    unittest.main()

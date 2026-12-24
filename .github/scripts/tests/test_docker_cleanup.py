"""Run scripts/ops/docker-cleanup.sh against fake docker/flock/systemctl and a fake /proc.

Only the 4 AM run may restart a Docker engine that builds left too big, and only with live-restore on,
nobody using the site and no deploy or build holding the locks; otherwise the cleanup is skipped as before.
"""
import os
from pathlib import Path
import shutil
import stat
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[3] / 'scripts/ops/docker-cleanup.sh'
FAKES = {
    'docker': r'''#!/bin/bash
echo "docker $*" >> "$CALLS"
case "$1" in
  info) [[ "$*" == *LiveRestore* ]] && echo "$LIVE_RESTORE" ;;
  exec) echo "$ACTIVE" ;;
  builder) echo "Total reclaimed space: 1GB" ;;
esac
exit 0
''',
    'systemctl': '#!/bin/bash\necho "systemctl $*" >> "$CALLS"\nprintf "VmRSS:\\t70000 kB\\nVmSwap:\\t0 kB\\n" > "$PROC/123/status"\n',
    'timeout': '#!/bin/bash\nwhile [[ "$1" == -* ]]; do shift; done\nshift\nexec "$@"\n',
    'flock': '#!/bin/bash\nexit "$FLOCK_RC"\n',
    'pidof': '#!/bin/bash\necho 123\n',
    'sleep': '#!/bin/bash\nexit 0\n',
    'pkill': '#!/bin/bash\nexit 0\n',
    'docker-leftovers.sh': '#!/bin/bash\necho "leftovers $1 MIN_MB=${MIN_MB:-}" >> "$CALLS"\n',
}


class DockerCleanupTests(unittest.TestCase):
    def run_cleanup(self, engine_mb, nightly=True, active='0', live_restore='true', flock_rc='0'):
        temp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, temp)
        binary, proc = temp / 'bin', temp / 'proc'
        for directory in (binary, proc / '123', temp / 'lock'):
            directory.mkdir(parents=True)
        for name, body in {**FAKES, 'cleanup.sh': SCRIPT.read_text().replace('/proc', str(proc)).replace('/run/lock', str(temp / 'lock'))}.items():
            (binary / name).write_text(body)
            (binary / name).chmod(0o755)
        (proc / '123/status').write_text(f'VmRSS:\t100000 kB\nVmSwap:\t{engine_mb * 1024 - 100000} kB\n')
        (proc / 'meminfo').write_text('MemAvailable:\t2000000 kB\n')
        (temp / 'calls').write_text('')
        env = dict(os.environ, PATH=f'{binary}:{os.environ["PATH"]}', CALLS=str(temp / 'calls'), PROC=str(proc),
                   ACTIVE=active, LIVE_RESTORE=live_restore, FLOCK_RC=flock_rc)
        env.pop('RESTART_ENGINE_WHEN_BIG', None)
        if nightly:
            env['RESTART_ENGINE_WHEN_BIG'] = '1'
        result = subprocess.run(['bash', str(binary / 'cleanup.sh'), 'finsim-app'], capture_output=True, text=True, env=env, timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout, (temp / 'calls').read_text()

    def test_nightly_restarts_big_engine_when_quiet_then_cleans_cache(self):
        out, calls = self.run_cleanup(1300)
        self.assertIn('systemctl restart docker', calls)
        self.assertIn('restarted engine', out)
        self.assertIn('1300MB -> 68MB', out)
        self.assertLess(calls.index('systemctl restart docker'), calls.index('docker builder prune'))

    def test_small_engine_is_not_restarted(self):
        out, calls = self.run_cleanup(300)
        self.assertNotIn('systemctl', calls)
        self.assertIn('docker builder prune', calls)

    def test_prune_drops_all_old_cache_not_only_dangling(self):
        out, calls = self.run_cleanup(300, nightly=False)
        prune = next(line for line in calls.splitlines() if 'builder prune' in line)
        self.assertIn('--all', prune)
        self.assertIn('until=48h', prune)

    def test_big_engine_is_left_alone_and_skipped(self):
        cases = {'after a deploy': dict(nightly=False), 'site in use': dict(active='2'), 'site not answering': dict(active=''),
                 'live-restore off': dict(live_restore='false'), 'deploy or build running': dict(flock_rc='1')}
        for name, options in cases.items():
            with self.subTest(name):
                out, calls = self.run_cleanup(1300, **options)
                self.assertNotIn('systemctl', calls)
                self.assertNotIn('docker builder prune', calls)
                self.assertIn('skipped', out)

    def test_nightly_removes_leftovers_only_when_the_site_is_quiet(self):
        out, calls = self.run_cleanup(300)
        self.assertIn('leftovers clean MIN_MB=2048', calls)
        self.assertLess(calls.index('docker builder prune'), calls.index('leftovers clean'))
        out, calls = self.run_cleanup(300, active='3')
        self.assertIn('leftovers report', calls)
        self.assertNotIn('leftovers clean', calls)
        self.assertIn('leftovers only counted', out)

    def test_leftovers_are_left_alone_after_a_deploy(self):
        out, calls = self.run_cleanup(300, nightly=False)
        self.assertNotIn('leftovers', calls)


if __name__ == '__main__':
    unittest.main()

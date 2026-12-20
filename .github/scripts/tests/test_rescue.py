"""Run scripts/ops/rescue.sh (先救再报) against a fake server: docker, curl, df, flock, systemctl and /proc.

It must leave a healthy site and a running production deploy alone, use only the agreed safe steps
(stop a staging build, restart a bloated engine with live-restore, clear old build cache, start or restart
the web app), and say plainly when a person is still needed.
"""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[3] / 'scripts/ops/rescue.sh'
FAKES = {
    'docker': r'''#!/bin/bash
echo "docker $*" >> "$CALLS"
case "$*" in
  "inspect finsim-postgres"*) cat "$S/db" ;;
  info*LiveRestore*) echo "$LIVE_RESTORE" ;;
  "restart finsim-app") [ "$RESTART_FIXES" = 1 ] && { echo 1 > "$S/ready"; echo healthy > "$S/db"; } ;;
  compose*"up -d --no-recreate") [ "$UP_FIXES" = 1 ] && { echo 1 > "$S/ready"; echo healthy > "$S/db"; } ;;
esac
exit 0
''',
    'curl': '#!/bin/bash\n[[ "$*" == *--resolve* && "$ENTRY_DOWN" = 1 ]] && { echo \'{"data":{"ready":false}}\'; exit 0; }\n'
            '[[ "$*" == *--resolve* ]] && { echo "curl entry" >> "$CALLS"; }\n'
            'n=$(( $(cat "$S/curls" 2>/dev/null || echo 0) + 1 )); echo $n > "$S/curls"\n'
            '[ -n "$READY_AFTER" ] && [ $n -gt "$READY_AFTER" ] && echo 1 > "$S/ready"\n'
            '[ "$(cat "$S/ready")" = 1 ] && echo \'{"success":true,"data":{"ready":true}}\' || echo \'{"data":{"ready":false}}\'\n',
    'df': '#!/bin/bash\necho "Filesystem 1024-blocks Used Available Capacity Mounted"\necho "/dev/vda3 82000000 1 $(( $(cat "$S/free") * 1048576 )) 50% /"\n',
    'flock': '#!/bin/bash\n[ "$RESCUE_BUSY" = 1 ] && [ "${@: -1}" = 6 ] && exit 1\n[ "$DEPLOY_BUSY" = 1 ] && [ "${@: -1}" = 9 ] && exit 1\n[ "$BUILDING" = 1 ] && [ "${@: -1}" = 8 ] && [ ! -f "$S/stopped" ] && exit 1\nexit 0\n',
    'fake_kill': '#!/bin/bash\ntouch "$S/stopped"\n',   # kill is a shell builtin; the script's call is redirected here
    'pgrep': '#!/bin/bash\n[ "$BUILDING" = 1 ] && echo 99999\nexit 0\n',
    'systemctl': '#!/bin/bash\necho "systemctl $*" >> "$CALLS"\nprintf "VmRSS:\\t80000 kB\\nVmSwap:\\t0 kB\\n" > "$PROC/123/status"\n',
    'pidof': '#!/bin/bash\necho 123\n',
    'timeout': '#!/bin/bash\nwhile [[ "$1" == -* ]]; do shift; done\nshift\nexec "$@"\n',
    'sleep': '#!/bin/bash\nexit 0\n',
}
CLEANUP = '''echo "docker-cleanup $CACHE_MAX_AGE" >> "$CALLS"
echo "$FREE_AFTER" > "$S/free"
[ "$CLEAN_FIXES" = 1 ] && { echo 1 > "$S/ready"; echo healthy > "$S/db"; }
exit 0
'''


class RescueTests(unittest.TestCase):
    def rescue(self, ready=1, db='healthy', free=20, engine=300, **options):
        temp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, temp)
        binary, proc, state, root = temp / 'bin', temp / 'proc', temp / 'state', temp / 'opt/finsim'
        for directory in (binary, proc / '123', state, root / 'current/scripts/ops', temp / 'lock'):
            directory.mkdir(parents=True)
        script = SCRIPT.read_text().replace('/proc', str(proc)).replace('/run/lock', str(temp / 'lock')).replace('/opt/finsim', str(root)).replace('kill -TERM', 'fake_kill -TERM')
        for name, body in {**FAKES, 'rescue.sh': script}.items():
            (binary / name).write_text(body)
            (binary / name).chmod(0o755)
        (root / 'current/scripts/ops/docker-cleanup.sh').write_text(CLEANUP)
        (proc / '123/status').write_text(f'VmRSS:\t100000 kB\nVmSwap:\t{engine * 1024 - 100000} kB\n')
        (state / 'ready').write_text(f'{ready}\n')
        (state / 'db').write_text(f'{db}\n')
        (state / 'free').write_text(f'{free}\n')
        (temp / 'calls').write_text('')
        env = dict(os.environ, PATH=f'{binary}:{os.environ["PATH"]}', CALLS=str(temp / 'calls'), S=str(state), PROC=str(proc),
                   LIVE_RESTORE=options.get('live_restore', 'true'), DEPLOY_BUSY=options.get('deploy_busy', '0'),
                   BUILDING=options.get('building', '0'), FREE_AFTER=str(options.get('free_after', 25)),
                   CLEAN_FIXES=options.get('clean_fixes', '0'), UP_FIXES=options.get('up_fixes', '0'),
                   RESTART_FIXES=options.get('restart_fixes', '0'), READY_AFTER=str(options.get('ready_after', '')),
                   ENTRY_DOWN=options.get('entry_down', '0'), RESCUE_BUSY=options.get('rescue_busy', '0'))
        result = subprocess.run(['bash', str(binary / 'rescue.sh')], capture_output=True, text=True, env=env, timeout=60)
        return result.returncode, result.stdout, (temp / 'calls').read_text()

    def test_healthy_site_is_left_alone(self):
        code, out, calls = self.rescue()
        self.assertEqual(code, 0, out)
        self.assertIn('正常', out)
        self.assertNotIn('systemctl', calls)
        self.assertNotIn('docker-cleanup', calls)

    def test_healthy_site_is_also_checked_through_its_entry(self):
        code, out, calls = self.rescue()
        self.assertIn('curl entry', calls)

    def test_broken_entry_is_reported_but_not_touched(self):
        # Caddy or the certificate down while the app is fine (Codex review on PR 85): the public cannot get in.
        code, out, calls = self.rescue(entry_down='1')
        self.assertEqual(code, 20, out)
        self.assertIn('入口程序（Caddy）', out)
        self.assertNotIn('systemctl', calls)
        self.assertNotIn('restart', calls)

    def test_only_one_rescue_runs_at_a_time(self):
        # The server cron and the GitHub watch both run it; the second one steps aside.
        code, out, calls = self.rescue(ready=0, db='unhealthy', free=0, rescue_busy='1')
        self.assertEqual(code, 0)
        self.assertIn('另一次值守正在运行', out)
        self.assertNotIn('docker-cleanup', calls)

    def test_running_production_deploy_is_left_alone(self):
        code, out, calls = self.rescue(ready=0, db='unhealthy', free=0, deploy_busy='1')
        self.assertEqual(code, 0)
        self.assertIn('正式站正在更新', out)
        self.assertNotIn('systemctl', calls)

    def test_full_disk_outage_like_2026_12_19_is_rescued_with_safe_steps_only(self):
        code, out, calls = self.rescue(ready=0, db='unhealthy', free=0, engine=2900, building='1', clean_fixes='1')
        self.assertEqual(code, 10, out)
        self.assertIn('停掉正在跑的试用站编译', out)
        self.assertIn('2900MB → 78MB', out)
        self.assertIn('磁盘空余 0G → 25G', out)
        self.assertIn('结果：已恢复', out)
        self.assertLess(calls.index('systemctl restart docker'), calls.index('docker-cleanup 1h'))
        self.assertNotIn('restart finsim-app', calls)   # not needed once the disk had room again

    def test_disk_nearly_full_is_cleaned_before_the_site_breaks(self):
        code, out, calls = self.rescue(free=2)
        self.assertEqual(code, 10, out)
        self.assertIn('docker-cleanup 1h', calls)
        self.assertNotIn('systemctl', calls)

    def test_web_app_is_started_then_restarted_when_still_down(self):
        code, out, calls = self.rescue(ready=0, restart_fixes='1')
        self.assertEqual(code, 10, out)
        self.assertIn('up -d --no-recreate', calls)
        self.assertIn('docker restart finsim-app', calls)

    def test_reports_a_person_is_needed_when_safe_steps_do_not_help(self):
        code, out, calls = self.rescue(ready=0, db='unhealthy')
        self.assertEqual(code, 20)
        self.assertIn('需要人处理', out)

    def test_short_outage_that_recovers_by_itself_is_not_reported(self):
        # Down for the first check and its two retries, back before anything is touched.
        code, out, calls = self.rescue(ready=0, ready_after=4)
        self.assertEqual(code, 0, out)
        self.assertIn('自己恢复', out)
        self.assertNotIn('做了', out)
        self.assertNotIn('up -d', calls)

    def test_disk_still_short_after_cleanup_needs_a_person(self):
        code, out, calls = self.rescue(free=2, free_after=2)
        self.assertEqual(code, 20, out)
        self.assertIn('docker-cleanup 1h', calls)
        self.assertIn('需要人处理：网站正常', out)
        self.assertNotIn('已恢复', out)

    def test_staging_build_is_not_stopped_just_for_a_big_engine(self):
        # Stopping a build half-way leaves layers Docker cannot clean; wait for the next check instead.
        code, out, calls = self.rescue(engine=2900, building='1')
        self.assertEqual(code, 0, out)
        self.assertNotIn('停掉正在跑的试用站编译', out)
        self.assertNotIn('systemctl', calls)
        self.assertIn('等下次检查', out)

    def test_engine_is_not_restarted_without_live_restore(self):
        code, out, calls = self.rescue(free=2, engine=2900, live_restore='false')
        self.assertNotIn('systemctl', calls)


if __name__ == '__main__':
    unittest.main()

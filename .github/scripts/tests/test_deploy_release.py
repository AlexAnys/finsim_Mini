"""Run scripts/ops/deploy-release.sh against fake docker/flock/timeout and fake helper scripts.

The release script is what actually touches production: locks, build limit, waiting for a quiet
moment, backup before migration, checking the new image before switching, and restoring the old
release when the first minutes go wrong. These tests pin that order and those refusals.
"""
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import textwrap
import time
import unittest

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / 'scripts/ops/deploy-release.sh'
SHA = 'a' * 40
OLD_SHA = 'b' * 40

FAKE_DOCKER = r'''#!/bin/bash
echo "docker $*" >> "$CALLS"
case "$*" in
  *" build "*)
    case "$FAIL" in
      build-network*) echo "npm error code: 'ECONNRESET'" >&2; /bin/sleep 1.1
        [ "$FAIL" = build-network ] && [ "$(grep -c '^docker .* build ' "$CALLS")" -gt 1 ] && exit 0
        exit 1 ;;
      build-code) echo "Type error: Property 'x' does not exist"; exit 1 ;;
    esac ;;
  *" exec -T "*psql*)
    if [ -s "$ACTIVITY" ]; then head -n1 "$ACTIVITY"; sed -i 1d "$ACTIVITY"; else echo 0; fi ;;
  *" run --rm "*_rehearsal*"migrate deploy"*) [ "$FAIL" = rehearsal ] && { printf 'Migration name: 2026_unique\nDETAIL: Key (name)=(a student) is duplicated.\n'; exit 1; } ;;
  *" run --rm "*"migrate deploy"*) [ "$FAIL" = migrate ] && exit 1 ;;
  *pg_restore*) echo "restored $(cat)" >> "$CALLS"
    [ "$FAIL" = restore ] && { echo 'CONTEXT: COPY User, line 1: "a student"' >&2; exit 1; } ;;
  *" run -d "*) echo candidate-id ;;
  logs*candidate) echo 'the app said why' ;;
  stop*finsim-staging-*) [ "$FAIL" = old-staging ] && exit 1 ;;
  inspect*finsim-staging-*) [ "$FAIL" = old-staging ] && { echo; exit 1; }; echo exited ;;
esac
exit 0
'''
FAKE_TIMEOUT = r'''#!/bin/bash
echo "timeout $*" >> "$CALLS"
while [[ "$1" == -* ]]; do shift; done
shift  # the limit
[ "$FAIL" = build-timeout ] && [[ "$*" == *" build "* ]] && exit 124
# The builder's own helper lives on, holding its output, after timeout has stopped the command.
[ "$FAIL" = build-timeout-helper ] && [[ "$*" == *" build "* ]] && { /bin/sleep 8 & exit 124; }
exec "$@"
'''
HELPERS = {
    'prepare-release.py': r'''import os, sys
root, sha = sys.argv[1], sys.argv[3]
release = os.path.join(root, 'releases', sha)
os.makedirs(os.path.join(release, 'lib/ai'), exist_ok=True)
for name in ('docker-compose.yml', 'docker-compose.staging.yml'):
    open(os.path.join(release, name), 'w').write('services: {}\n')
open(os.path.join(release, 'lib/ai/text-model-policy.json'), 'w').write('{}')
open(os.environ['CALLS'], 'a').write('prepare-release\n')
print(release)
''',
    'sync-env.py': r'''import shutil, sys, os
shutil.copy(sys.argv[1], sys.argv[2])
open(sys.argv[2], 'a').write('APP_GIT_SHA=%s\n' % sys.argv[4])
open(os.environ['CALLS'], 'a').write('sync-env\n')
''',
    'backup.sh': 'echo backup >> "$CALLS"; [ "$FAIL" = backup ] && exit 1; mkdir -p "$1/backups/x"; echo dump > "$1/backups/x/database.dump"; echo "$1/backups/x"\n',
    'live-check.py': r'''import os, sys
open(os.environ['CALLS'], 'a').write('live-check %s\n' % sys.argv[1])
sys.exit(1 if os.environ.get('FAIL') == sys.argv[1] else 0)
''',
    'verify-ready.py': "import os; open(os.environ['CALLS'], 'a').write('verify-ready\\n')\n",
    'update-health-guard.py': "import os; open(os.environ['CALLS'], 'a').write('health-guard\\n')\n",
    'install-schedule.sh': 'echo install-schedule >> "$CALLS"\n',
    'docker-cleanup.sh': 'echo "docker-cleanup CACHE_ONLY=${CACHE_ONLY:-0} $CACHE_MAX_AGE" >> "$CALLS"; set -- $FREE_AFTER_CLEANUP; n=$(grep -c "^docker-cleanup" "$CALLS"); [ $# -gt 0 ] && echo "${!n:-${!#}}" > "$FREE_FILE"; exit 0\n',
}
# Free space in GB as df -Pk would report it for /var/lib/docker.
FAKE_DF = r'''#!/bin/bash
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
echo "/dev/vda3 82000000 1 $(( $(cat "$FREE_FILE") * 1048576 )) 50% /"
'''


def executable(path, body):
    path.write_text(body)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


class DeployReleaseTests(unittest.TestCase):
    def deploy(self, environment='production', sha=SHA, fail='', activity=(), free_gb=40, free_after_cleanup=''):
        temp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, temp)
        ops, binary, root = temp / 'ops', temp / 'bin', temp / 'srv'
        for directory in (ops, binary, root, temp / 'cron.d', temp / 'lock'):
            directory.mkdir()
        # Only the host paths change; everything else is the script as it runs on the server.
        script = SCRIPT.read_text().replace('/etc/cron.d', str(temp / 'cron.d')).replace('/etc/logrotate.d', str(temp / 'cron.d')).replace('/run/lock', str(temp / 'lock'))
        executable(ops / 'deploy-release.sh', script)
        for name, body in HELPERS.items():
            executable(ops / name, body)
        executable(binary / 'docker', FAKE_DOCKER)
        executable(binary / 'timeout', FAKE_TIMEOUT)
        executable(binary / 'flock', '#!/bin/bash\necho "flock $*" >> "$CALLS"\n')
        executable(binary / 'df', FAKE_DF)
        (temp / 'free').write_text(f'{free_gb}\n')
        executable(binary / 'sleep', '#!/bin/bash\necho "sleep $*" >> "$CALLS"\n')
        compose = 'docker-compose.yml' if environment == 'production' else 'docker-compose.staging.yml'
        old = root / 'releases' / OLD_SHA
        old.mkdir(parents=True)
        (old / compose).write_text('services: {old: {}}\n')
        (root / 'current').symlink_to(old)
        (root / compose).symlink_to(Path('current') / compose)
        (root / '.env').write_text('OLD=1\n')
        (temp / 'cron.d/finsim-staging').write_text('old schedule')
        (temp / 'activity').write_text(''.join(f'{line}\n' for line in activity))
        env = dict(os.environ, PATH=f'{binary}:{os.environ["PATH"]}', CALLS=str(temp / 'calls'),
                   ACTIVITY=str(temp / 'activity'), FAIL=fail, FREE_FILE=str(temp / 'free'),
                   FREE_AFTER_CLEANUP=str(free_after_cleanup))
        (temp / 'calls').write_text('')
        # Into files, not pipes: how long the script itself takes, not whatever it left running.
        with open(temp / 'out', 'w') as out, open(temp / 'err', 'w') as err:
            started = time.monotonic()
            result = subprocess.run(['bash', str(ops / 'deploy-release.sh'), str(root), environment, str(temp / 'src.tgz'), sha],
                                    stdout=out, stderr=err, env=env, timeout=60)
            self.seconds = time.monotonic() - started
        result.stdout, result.stderr = (temp / 'out').read_text(), (temp / 'err').read_text()
        calls = (temp / 'calls').read_text().splitlines()
        return result, calls, root, old

    @staticmethod
    def index(calls, needle):
        return next((i for i, call in enumerate(calls) if needle in call), None)

    def test_rejects_short_sha_before_touching_anything(self):
        result, calls, root, _ = self.deploy(sha='abc123')
        self.assertEqual(result.returncode, 2)
        self.assertEqual(calls, [])

    def test_production_order_backup_migrate_check_switch_watch(self):
        result, calls, root, _ = self.deploy()
        self.assertEqual(result.returncode, 0, result.stderr)
        order = ['compose', ' build ', 'pg_isready', 'psql', 'backup', 'prisma migrate deploy', 'live-check candidate',
                 'verify-ready', 'live-check watch', 'health-guard', 'install-schedule', 'docker-cleanup']
        positions = [self.index(calls, step) for step in order]
        self.assertNotIn(None, positions, dict(zip(order, positions)))
        self.assertEqual(positions, sorted(positions), dict(zip(order, positions)))
        # Many deploys a day: what older builds left goes at once, not two days later (disk 91% on 2026-12-24).
        self.assertIn('docker-cleanup CACHE_ONLY=0 6h', calls)
        self.assertRegex(result.stdout, r'(?m)^backups: 1, \S+\nreleases: 2, \S+$')
        self.assertEqual((root / 'last-deployed-sha').read_text().strip(), SHA)
        self.assertEqual(os.readlink(root / 'current'), str(root / 'releases' / SHA))
        self.assertIn(f'APP_GIT_SHA={SHA}', (root / '.env').read_text())

    def test_migrations_run_on_the_restored_backup_before_the_live_database(self):
        result, calls, _, _ = self.deploy()
        self.assertEqual(result.returncode, 0, result.stderr)
        order = ['createdb -U finsim -T template0 finsim_rehearsal', 'restored dump', '_rehearsal" exec', '--entrypoint node_modules/.bin/prisma app migrate deploy']
        positions = [self.index(calls, step) for step in order]
        self.assertNotIn(None, positions, dict(zip(order, positions)))
        self.assertEqual(positions, sorted(positions), dict(zip(order, positions)))
        drops = [i for i, call in enumerate(calls) if 'dropdb' in call]
        self.assertEqual(len(drops), 2)
        self.assertTrue(drops[0] < positions[0] and positions[2] < drops[1] < positions[3])
        self.assertTrue(all(calls[i].endswith(' finsim_rehearsal') for i in drops))
        # Into the copy and nowhere else; the first error stops it.
        self.assertTrue(calls[self.index(calls, 'pg_restore')].endswith(' pg_restore -U finsim -d finsim_rehearsal --no-owner --exit-on-error'))

    def test_migration_failing_on_the_copy_never_reaches_the_live_database(self):
        result, calls, root, old = self.deploy(fail='rehearsal')
        self.assertNotEqual(result.returncode, 0)
        self.assertIsNone(self.index(calls, '--entrypoint node_modules/.bin/prisma app migrate deploy'))
        self.assertIn('dropdb', [call for call in calls if 'finsim_rehearsal' in call][-1])
        self.assertIsNone(self.index(calls, 'live-check'))
        self.assertEqual(os.readlink(root / 'current'), str(old))

    def test_rows_quoted_by_a_failure_stay_off_the_public_log(self):
        for fail, log in [('rehearsal', 'migrate-rehearsal.log'), ('restore', 'restore.log')]:
            with self.subTest(fail=fail):
                result, _, root, _ = self.deploy(fail=fail)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn('a student', result.stdout + result.stderr)
                self.assertIn('a student', next(root.glob(f'deployment-history/*/{log}')).read_text())
                self.assertEqual('Migration name: 2026_unique' in result.stderr, fail == 'rehearsal')

    def test_the_copy_is_reached_only_from_the_live_address(self):
        """The rehearsal appends to DATABASE_URL, which would point at the live database if it ended in anything else."""
        for name in ['docker-compose.yml', 'docker-compose.staging.yml']:
            self.assertRegex((ROOT / name).read_text(), r'(?m)^      - DATABASE_URL=.+:5432/finsim$')
        command = re.search(r"-c \\\n  '(\[ .*?)'\n", SCRIPT.read_text()).group(1).replace('exec node_modules/.bin/prisma migrate deploy', 'printenv DATABASE_URL')
        for url, expected in [('postgresql://u:p@db:5432/finsim', 'postgresql://u:p@db:5432/finsim_rehearsal\n'),
                              ('postgresql://u:p@db:5432/finsim?schema=public', '')]:
            run = subprocess.run(['sh', '-c', command], env={**os.environ, 'DATABASE_URL': url}, stdout=subprocess.PIPE, text=True)
            self.assertEqual(run.stdout, expected)

    def test_short_of_disk_clears_cache_then_refuses_to_build(self):
        result, calls, root, _ = self.deploy(free_gb=3, free_after_cleanup=5)
        self.assertEqual(result.returncode, 75)
        self.assertIn('少于 8GB', result.stderr)
        self.assertEqual(calls.count('docker-cleanup CACHE_ONLY=1 6h'), 3)
        self.assertEqual(calls.count('sleep 300'), 2)
        for step in (' build ', 'backup', 'migrate deploy', 'live-check'):
            self.assertIsNone(self.index(calls, step), step)
        self.assertFalse((root / 'last-deployed-sha').exists())

    def test_short_of_disk_builds_once_cache_cleared(self):
        result, calls, root, _ = self.deploy(free_gb=3, free_after_cleanup=20)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertLess(self.index(calls, 'docker-cleanup CACHE_ONLY=1'), self.index(calls, ' build '))
        self.assertEqual((root / 'last-deployed-sha').read_text().strip(), SHA)
        self.assertEqual((calls.count('docker-cleanup CACHE_ONLY=1 6h'), calls.count('sleep 300')), (1, 0))

    def test_a_cleanup_cut_short_is_tried_again(self):
        # 2026-12-24: the first one stopped at the engine's memory limit with 7 GB free, and the deploy was refused.
        result, calls, root, _ = self.deploy(free_gb=7, free_after_cleanup='7 10')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((calls.count('docker-cleanup CACHE_ONLY=1 6h'), calls.count('sleep 300')), (2, 1))
        goes = [i for i, call in enumerate(calls) if call == 'docker-cleanup CACHE_ONLY=1 6h']
        self.assertIn('flock -u 8', calls[:goes[0]])
        self.assertIn('flock -w 3600 8', calls[goes[-1]:self.index(calls, ' build ')])

    def test_enough_disk_builds_without_extra_cleanup(self):
        result, calls, root, _ = self.deploy()
        self.assertIsNone(self.index(calls, 'CACHE_ONLY=1'))

    def test_build_past_limit_stops_before_backup_and_migration(self):
        result, calls, root, old = self.deploy(fail='build-timeout')
        self.assertEqual(result.returncode, 124)
        self.assertIn('ran past 2400s', result.stderr)
        for step in ('backup', 'migrate deploy', 'live-check'):
            self.assertIsNone(self.index(calls, step), step)
        self.assertFalse((root / 'last-deployed-sha').exists())
        self.assertEqual(os.readlink(root / 'current'), str(old))

    def test_the_limit_holds_when_a_helper_outlives_the_build(self):
        result, calls, _, _ = self.deploy(environment='staging', fail='build-timeout-helper')
        self.assertEqual(result.returncode, 124)
        self.assertLess(self.seconds, 6)
        self.assertIsNone(self.index(calls, 'backup'))

    def test_download_cut_off_during_the_build_is_tried_once_more(self):
        result, calls, root, _ = self.deploy(environment='staging', fail='build-network')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(sum(c.startswith('docker ') and ' build ' in c for c in calls), 2)
        self.assertIn('building once more', result.stderr)
        limits = [int(c.split()[2]) for c in calls if c.startswith('timeout ') and ' build ' in c]
        self.assertEqual(limits[0], 2400)
        self.assertTrue(300 < limits[1] < 2400, limits)   # one limit for both tries
        self.assertEqual((root / 'last-deployed-sha').read_text().strip(), SHA)

    def test_build_that_keeps_failing_stops_after_the_second_try(self):
        result, calls, root, old = self.deploy(fail='build-network-again')
        self.assertEqual(result.returncode, 1)
        self.assertEqual(sum(c.startswith('docker ') and ' build ' in c for c in calls), 2)
        for step in ('backup', 'migrate deploy', 'live-check'):
            self.assertIsNone(self.index(calls, step), step)
        self.assertEqual(os.readlink(root / 'current'), str(old))

    def test_a_failure_of_the_code_itself_is_not_tried_again(self):
        result, calls, root, old = self.deploy(fail='build-code')
        self.assertEqual(result.returncode, 1)
        self.assertEqual(sum(c.startswith('docker ') and ' build ' in c for c in calls), 1)
        self.assertEqual(os.readlink(root / 'current'), str(old))

    def test_failed_backup_never_migrates(self):
        result, calls, root, old = self.deploy(fail='backup')
        self.assertNotEqual(result.returncode, 0)
        self.assertIsNone(self.index(calls, 'migrate deploy'))
        self.assertEqual(os.readlink(root / 'current'), str(old))

    def test_unhealthy_candidate_is_never_switched_in(self):
        result, calls, root, old = self.deploy(fail='candidate')
        self.assertNotEqual(result.returncode, 0)
        self.assertIsNone(self.index(calls, 'verify-ready'))
        self.assertEqual(os.readlink(root / 'current'), str(old))
        self.assertEqual((root / '.env').read_text(), 'OLD=1\n')
        self.assertFalse((root / 'last-deployed-sha').exists())
        self.assertIn('migrations are never automatically reversed', result.stderr)

    def test_failed_watch_restores_previous_release(self):
        result, calls, root, old = self.deploy(fail='watch')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(os.readlink(root / 'current'), str(old))
        self.assertEqual((root / '.env').read_text(), 'OLD=1\n')
        self.assertIn('old', (root / 'docker-compose.yml').read_text())
        self.assertFalse((root / 'last-deployed-sha').exists())
        restart = [c for c in calls if ' up -d app' in c]
        self.assertTrue(restart and f'--env-file {root}/.env' in restart[-1], restart)

    def test_production_waits_for_a_quiet_moment(self):
        result, calls, _, _ = self.deploy(activity=['3', '1', '0'])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([c for c in calls if c.startswith('sleep 60')], ['sleep 60', 'sleep 60'])
        self.assertLess(self.index(calls, 'sleep 60'), self.index(calls, 'backup'))

    def test_unreadable_activity_switches_without_waiting(self):
        # Current behaviour, pinned so a change to it is deliberate: an unreadable count does not block.
        result, calls, _, _ = self.deploy(activity=['ERROR'])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('activity check unavailable', result.stderr)
        self.assertFalse([c for c in calls if c.startswith('sleep 60')])

    def test_staging_skips_the_quiet_wait_and_the_host_steps(self):
        result, calls, root, _ = self.deploy(environment='staging', activity=['5'])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIsNone(self.index(calls, 'psql'))
        self.assertIsNone(self.index(calls, 'health-guard'))
        self.assertIsNone(self.index(calls, 'docker stop'))
        self.assertNotIn('old shared staging', result.stdout)

    def test_production_keeps_the_old_shared_staging_stopped_and_its_data(self):
        for fail in ['', 'old-staging']:  # already gone: docker stop fails, the release does not
            with self.subTest(fail=fail):
                result, calls, root, _ = self.deploy(fail=fail)
                self.assertEqual(result.returncode, 0, result.stderr)
                for name in ['finsim-staging-app', 'finsim-staging-postgres']:
                    self.assertLess(self.index(calls, 'live-check watch'), self.index(calls, f'docker stop -t 30 {name}'))
                    self.assertIn(f"old shared staging: {name} {'not there, or docker did not answer' if fail else 'exited'}\n", result.stdout)
                self.assertFalse((root.parent / 'cron.d/finsim-staging').exists())
                self.assertEqual([call for call in calls if 'finsim-staging-' in call and 'docker-cleanup' not in call and not re.search(r'docker (stop|inspect) ', call)], [])

    def test_a_version_that_never_became_healthy_leaves_its_log(self):
        result, calls, root, _ = self.deploy(fail='candidate')
        self.assertNotEqual(result.returncode, 0)
        self.assertLess(self.index(calls, 'docker logs --tail 200 finsim-candidate'), max(i for i, call in enumerate(calls) if call == 'docker rm -f finsim-candidate'))
        self.assertEqual(next(root.glob('deployment-history/*/candidate.log')).read_text(), 'the app said why\n')
        self.assertNotIn('the app said why', result.stdout + result.stderr)  # production's log is public


if __name__ == '__main__':
    unittest.main()

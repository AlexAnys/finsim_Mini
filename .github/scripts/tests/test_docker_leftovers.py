"""Run scripts/ops/docker-leftovers.sh against a fake Docker folder and fake docker/flock/pidof.

Only layers that nothing uses may go; anything an image or container uses, container mounts, folders the
build cache mentions, fresh folders and mounted folders stay. The engine is stopped only around the move,
always started again, and a failed check after the restart moves everything back.
"""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest

SCRIPT = Path(__file__).resolve().parents[3] / 'scripts/ops/docker-leftovers.sh'
DOCKER = r'''#!/bin/bash
echo "docker $*" >> "$CALLS"
case "$1" in
  info) [[ -f "$STATE/up" && ! -f "$STATE/engine_mute" ]] || exit 1; [[ "$*" == *LiveRestore* ]] && cat "$STATE/live_restore"; exit 0 ;;
  images) cat "$STATE/images" ;;
  ps) cat "$STATE/containers" ;;
  inspect) id="${@: -1}"; [[ -f "$STATE/inspect_fails" ]] && exit 1; cat "$STATE/inspect/$id" ;;
esac
'''
FAKES = {
    'docker': DOCKER,
    'pidof': '#!/bin/bash\n[[ -f "$STATE/up" ]] && echo 123\n',
    'flock': '#!/bin/bash\nexit "${FLOCK_RC:-0}"\n',
    'timeout': '#!/bin/bash\nwhile [[ "$1" == -* ]]; do shift; done\nshift\nexec "$@"\n',
    'ionice': '#!/bin/bash\nwhile [[ "$1" == -* ]]; do shift; done\nexec "$@"\n',
    'sleep': '#!/bin/bash\nexit 0\n',
}
OLD = time.time() - 5 * 3600


def fid(name):
    """A folder id the way BuildKit names them: 25 lowercase letters and digits."""
    return (name + '0' * 25)[:25]


def chain(name):
    return (name.encode().hex() + 'a' * 64)[:64]


class Host:
    """A fake /var/lib/docker with one image, one container, build cache and some leftovers."""

    def __init__(self, test):
        self.temp = Path(tempfile.mkdtemp())
        test.addCleanup(shutil.rmtree, self.temp)
        self.root, self.state, self.bin = self.temp / 'docker', self.temp / 'state', self.temp / 'bin'
        for d in (self.root / 'overlay2/l', self.root / 'image/overlay2/layerdb/sha256', self.root / 'image/overlay2/layerdb/mounts',
                  self.root / 'buildkit', self.state / 'inspect', self.bin, self.temp / 'lock'):
            d.mkdir(parents=True)
        for name, body in FAKES.items():
            (self.bin / name).write_text(body)
            (self.bin / name).chmod(0o755)
        (self.state / 'up').touch()
        (self.state / 'site_ok').touch()
        (self.state / 'live_restore').write_text('true\n')
        (self.temp / 'mounts').write_text('')
        (self.temp / 'calls').write_text('')
        # image app: base + top; container web runs it with its own upper folder
        self.folder('base', layer='base')
        self.folder('top', layer='top')
        self.folder('webupper')
        (self.root / 'image/overlay2/layerdb/mounts/web').mkdir()
        (self.root / 'image/overlay2/layerdb/mounts/web/mount-id').write_text(fid('webupper'))
        (self.root / 'image/overlay2/layerdb/mounts/web/init-id').write_text(fid('webupper') + '-init')
        o = self.root / 'overlay2'
        (self.state / 'images').write_text('app\n')
        (self.state / 'containers').write_text('web\n')
        top, base, web = fid('top'), fid('base'), fid('webupper')
        (self.state / 'inspect/app').write_text(f'{o}/{top}/diff:{o}/{base}/diff\n')
        (self.state / 'inspect/web').write_text(f'{o}/{web}/diff:{o}/{top}/diff:{o}/{base}/diff\n')
        # leftovers and things that must stay
        self.folder('leaked', layer='leaked', mb=2)          # image-store layer no image uses
        self.folder('orphan', mb=1)                                  # nothing refers to it
        self.folder('cached', layer='cached')                  # BuildKit still mentions it
        self.folder('bkonly')                                        # BuildKit's own folder
        self.folder('fresh', old=False)                              # a build may be writing it now
        (self.root / 'buildkit/cache.db').write_bytes(b'\x00' + chain('cached').encode() + b'\x00' + fid('bkonly').encode() + b'\x00')

    def folder(self, name, layer=None, mb=0, old=True):
        f = self.root / 'overlay2' / fid(name)
        (f / 'diff').mkdir(parents=True)
        (f / 'link').write_text(name.upper().ljust(26, 'X')[:26])
        if mb:
            (f / 'diff/blob').write_bytes(b'\0' * mb * 1024 * 1024)
        if layer:
            (self.root / 'image/overlay2/layerdb/sha256' / chain(layer)).mkdir()
            (self.root / 'image/overlay2/layerdb/sha256' / chain(layer) / 'cache-id').write_text(fid(name))
        if old:
            os.utime(f, (OLD, OLD))

    def run(self, mode='clean', **env):
        e = dict(os.environ, PATH=f'{self.bin}:{os.environ["PATH"]}', CALLS=str(self.temp / 'calls'), STATE=str(self.state),
                 DOCKER_ROOT=str(self.root), LOCK_DIR=str(self.temp / 'lock'), MOUNTS_FILE=str(self.temp / 'mounts'),
                 ENGINE_STOP=f'echo stop >> {self.temp}/calls; rm -f {self.state}/up',
                 ENGINE_START=f'echo start >> {self.temp}/calls; touch {self.state}/up',
                 SITE_CHECK=f'test -f {self.state}/site_ok', MIN_USED='2')
        e.update(env)
        result = subprocess.run(['bash', str(SCRIPT), mode], capture_output=True, text=True, env=e, timeout=60)
        return result.returncode, result.stdout + result.stderr, (self.temp / 'calls').read_text()

    def exists(self, name):
        return (self.root / 'overlay2' / fid(name)).exists()

    def layer(self, name):
        return (self.root / 'image/overlay2/layerdb/sha256' / chain(name)).exists()

    def kept_everything(self):
        return all(self.exists(n) for n in ('base', 'top', 'webupper', 'leaked', 'orphan', 'cached', 'bkonly', 'fresh')) and self.layer('leaked')


class DockerLeftoversTests(unittest.TestCase):
    def test_report_counts_leftovers_and_changes_nothing(self):
        host = Host(self)
        rc, out, calls = host.run('report')
        self.assertEqual(rc, 0, out)
        self.assertRegex(out, r'unused: 1 image-store layers [23]MB, 1 orphan folders [12]MB; in use: 3 folders')
        self.assertNotIn('stop', calls.split())
        self.assertTrue(host.kept_everything())

    def test_clean_removes_only_what_nothing_uses_and_keeps_the_engine_running(self):
        host = Host(self)
        rc, out, calls = host.run()
        self.assertEqual(rc, 0, out)
        self.assertFalse(host.exists('leaked'))
        self.assertFalse(host.layer('leaked'))
        self.assertFalse(host.exists('orphan'))
        for kept in ('base', 'top', 'webupper', 'cached', 'bkonly', 'fresh'):
            self.assertTrue(host.exists(kept), kept)
        self.assertTrue(host.layer('base') and host.layer('cached'))
        self.assertEqual([l for l in calls.splitlines() if l in ('stop', 'start')], ['stop', 'start'])
        self.assertTrue((host.state / 'up').exists())
        self.assertFalse((host.root / '.leftovers-trash').exists())
        self.assertIn('done', out)

    def test_folders_named_by_container_mount_records_stay(self):
        host = Host(self)
        for name in ('one', 'two'):  # Docker writes these ids without a trailing newline
            (host.root / 'image/overlay2/layerdb/mounts' / name).mkdir()
            (host.root / 'image/overlay2/layerdb/mounts' / name / 'mount-id').write_text(fid('orphan' if name == 'one' else 'zzz'))
            (host.root / 'image/overlay2/layerdb/mounts' / name / 'init-id').write_text(fid('none') + '-init')
        rc, out, _ = host.run()
        self.assertEqual(rc, 0, out)
        self.assertTrue(host.exists('orphan'))
        self.assertFalse(host.exists('leaked'))

    def test_failed_check_after_restart_moves_everything_back(self):
        host = Host(self)
        host.state.joinpath('images').write_text('app\n')
        rc, out, calls = host.run(SITE_CHECK=f'test -f {host.state}/site_ok && ! test -f {host.state}/restarted',
                                  ENGINE_START=f'echo start >> {host.temp}/calls; touch {host.state}/up {host.state}/restarted')
        self.assertEqual(rc, 1, out)
        self.assertIn('moving everything back', out)
        self.assertTrue(host.kept_everything())
        self.assertTrue((host.state / 'up').exists())
        self.assertFalse((host.root / '.leftovers-trash').exists())

    def test_engine_that_does_not_answer_moves_everything_back(self):
        host = Host(self)
        rc, out, calls = host.run(ENGINE_START=f'echo start >> {host.temp}/calls; touch {host.state}/up {host.state}/engine_mute')
        self.assertEqual(rc, 1, out)
        self.assertIn('the engine does not answer', out)
        self.assertTrue(host.kept_everything())

    def test_unreadable_image_after_restart_moves_everything_back(self):
        host = Host(self)
        rc, out, calls = host.run(ENGINE_START=f'echo start >> {host.temp}/calls; touch {host.state}/up {host.state}/inspect_fails')
        self.assertEqual(rc, 1, out)
        self.assertIn('an image cannot be read or lost a folder', out)
        self.assertTrue(host.kept_everything())

    def test_refuses_when_unsafe(self):
        cases = {
            'a build, deploy or rescue holds a lock': (dict(FLOCK_RC='1'), None, 'skipped'),
            'listing too small to trust': (dict(MIN_USED='50'), None, 'looks wrong'),
            'an image cannot be inspected': ({}, 'inspect_fails', 'could not inspect'),
            'site already down': ({}, 'no_site', 'site is not ready'),
            'too little to be worth it': (dict(MIN_MB='100'), None, 'nothing worth'),
            'live-restore off': ({}, 'no_live_restore', 'live-restore is off'),
        }
        for name, (env, setup, message) in cases.items():
            with self.subTest(name):
                host = Host(self)
                if setup == 'inspect_fails':
                    (host.state / 'inspect_fails').touch()
                if setup == 'no_live_restore':
                    (host.state / 'live_restore').write_text('false\n')
                if setup == 'no_site':
                    (host.state / 'site_ok').unlink()
                rc, out, calls = host.run(**env)
                self.assertIn(message, out)
                self.assertNotIn('stop', calls.split())
                self.assertTrue(host.kept_everything())

    def test_mounted_leftover_stops_everything(self):
        host = Host(self)
        (host.temp / 'mounts').write_text('overlay /x overlay rw,lowerdir=/var/lib/docker/overlay2/l/' + 'LEAKED'.ljust(26, 'X') + ' 0 0\n')
        rc, out, calls = host.run()
        self.assertEqual(rc, 1, out)
        self.assertIn('is mounted', out)
        self.assertNotIn('stop', calls.split())
        self.assertTrue(host.kept_everything())

    def test_leftover_trash_is_finished_only_if_it_was_checked(self):
        host = Host(self)
        trash = host.root / '.leftovers-trash/overlay2/old'
        trash.mkdir(parents=True)
        rc, out, _ = host.run()
        self.assertEqual(rc, 1, out)
        self.assertIn('look before removing it', out)
        self.assertTrue(trash.exists())
        (host.root / '.leftovers-trash/.checked').touch()
        rc, out, _ = host.run()
        self.assertEqual(rc, 0, out)
        self.assertIn('finished deleting', out)
        self.assertFalse(trash.exists())


if __name__ == '__main__':
    unittest.main()

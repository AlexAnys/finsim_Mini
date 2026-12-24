"""Check the host-guard upgrade."""
import importlib.util
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location('guard', ROOT / 'scripts/ops/update-health-guard.py')
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


class DockerfileTests(unittest.TestCase):
    def test_every_stage_that_fetches_prisma_engines_uses_the_mirror(self):
        """ENV is inherited through FROM, not through COPY --from: the builder stage missed it until 2026-12-23."""
        mirrored, stage, fetches = {}, None, []
        for line in (ROOT / 'Dockerfile').read_text().splitlines():
            words = line.split()
            if words[:1] == ['FROM']:
                stage = words[3] if len(words) > 3 else words[1]
                mirrored[stage] = mirrored.get(words[1], False)
            elif line.startswith('ENV PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/'):
                mirrored[stage] = True
            elif words[:1] == ['RUN'] and ('npm ci' in line or 'prisma generate' in line):
                fetches.append(stage)
                self.assertTrue(mirrored[stage], f'{stage}: {line}')
        self.assertEqual(fetches, ['deps', 'builder'])


class GuardTests(unittest.TestCase):
    def test_upgrade_retains_policy_and_backup_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'health-guard.sh'
            original = ('URL="https://finsim.anlanai.cn/login"\nFAIL_THRESHOLD=4\n'
                        'docker compose -f "$COMPOSE_FILE" up -d\n')
            path.write_text(original)
            path.chmod(0o755)
            guard.upgrade(path)
            self.assertIn('/api/health/ready', path.read_text())
            self.assertIn('FAIL_THRESHOLD=4', path.read_text())
            self.assertIn('-p finsim up -d --no-recreate', path.read_text())
            before = path.read_bytes()
            guard.upgrade(path)
            self.assertEqual(path.read_bytes(), before)
            self.assertEqual(path.with_name(path.name + '.before-readiness').read_text(), original)
            self.assertEqual(path.stat().st_mode & 0o777, 0o755)

    def test_custom_guard_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'guard.sh'
            path.write_text('URL="https://custom.invalid/check"')
            with self.assertRaisesRegex(ValueError, 'Unrecognized'):
                guard.upgrade(path)
            self.assertEqual(path.read_text(), 'URL="https://custom.invalid/check"')


if __name__ == '__main__':
    unittest.main()

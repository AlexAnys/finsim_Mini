"""Staging is public and so is the seed's password: scripts/ops/staging-accounts.mjs closes it after every deploy."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / 'scripts/ops/staging-accounts.mjs'
WORKFLOW = ROOT / '.github/workflows/deploy-staging.yml'
PASSWORD = '0123456789abcdef' * 2
MODULES = {
    'bcryptjs': 'module.exports = { hash: async (text, rounds) => `hash(${text},${rounds})` };',
    '@prisma/client': """module.exports = { PrismaClient: class {
  constructor() { this.user = { updateMany: async (q) => { console.log(JSON.stringify(q)); return { count: Number(process.env.FOUND) }; } }; }
  async $disconnect() { console.log("disconnected"); }
} };""",
}


class StagingAccountsTests(unittest.TestCase):
    def run_script(self, environment='staging', password=PASSWORD, found=9):
        with tempfile.TemporaryDirectory() as directory:
            for name, body in MODULES.items():
                package = Path(directory) / 'node_modules' / name
                package.mkdir(parents=True)
                (package / 'index.js').write_text(body)
            # Piped into node from the app's folder, exactly as on the server.
            return subprocess.run(['node', '--input-type=module', '-'], input=SCRIPT.read_text(), cwd=directory, capture_output=True, text=True,
                                  env={'PATH': os.environ['PATH'], 'APP_ENV': environment, 'SMOKE_ADMIN_PASSWORD': password, 'FOUND': str(found)})

    def test_administrators_get_this_runs_password_and_real_people_none(self):
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        admins, others, message, closed = result.stdout.splitlines()
        self.assertEqual(json.loads(admins), {'where': {'role': 'admin'}, 'data': {'passwordHash': f'hash({PASSWORD},12)'}})
        others = json.loads(others)
        # The seed's teachers and students stay as they are: agents walk through a change as them.
        seed = set(re.findall(r'\w+@finsim\.edu\.cn', (ROOT / 'prisma/seed.ts').read_text())) - {'admin@finsim.edu.cn'}
        self.assertEqual(set(others['where'].pop('email')['notIn']), seed)
        self.assertEqual(others['where'], {'role': {'not': 'admin'}})
        self.assertRegex(others['data']['passwordHash'], r'^hash\([0-9a-f]{64},12\)$')
        self.assertNotIn(others['data']['passwordHash'], self.run_script().stdout)   # another one every time, told to nobody
        self.assertEqual(closed, 'disconnected')
        self.assertNotIn(PASSWORD, message)

    def test_refuses_production_and_guessable_passwords(self):
        for case in ({'environment': 'production'}, {'environment': ''}, {'password': ''}, {'password': 'password123'}, {'found': 0}):
            with self.subTest(**case):
                result = self.run_script(**case)
                self.assertNotEqual(result.returncode, 0)
                if 'found' not in case:
                    self.assertNotIn('where', result.stdout)   # stopped before the database

    def test_every_deploy_sets_it_before_the_browser_tests(self):
        steps = re.split(r'\n      - ', WORKFLOW.read_text())
        at = lambda text: next(i for i, step in enumerate(steps) if text in step)
        pick, close, smoke = at('openssl rand -hex 16'), at('staging-accounts.mjs'), at('run: npx playwright test')
        self.assertTrue(at('verify-ready.py') < pick < close < smoke)
        self.assertLess(steps[pick].index('::add-mask::'), steps[pick].index('GITHUB_OUTPUT'))
        for step in (pick, close):   # the same condition as the tests: never skipped while they run
            self.assertIn("if: needs.changes.outputs.deploy == 'true'", steps[step])
        users = [i for i, step in enumerate(steps) if 'steps.admin.outputs.password' in step]
        self.assertEqual(users, [close, smoke])   # no other step sees it

    def test_smoke_tests_use_it(self):
        text = (ROOT / 'tests/e2e/smoke/_setup.ts').read_text()
        self.assertIn('admin@finsim.edu.cn", password: process.env.SMOKE_ADMIN_PASSWORD || "password123"', text)


if __name__ == '__main__':
    unittest.main()

"""The repository and its Actions logs and artifacts are public.

Workflows and the ops scripts they run on the server must not print logs, resolved configuration
or query results in plain text. Such commands are allowed only when their output is captured,
counted, written to a file, or sits between "# >>> encrypted" and "# <<< encrypted" and is then
encrypted with openssl cms. Staging/production artifacts must be ciphertext only.
"""
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import textwrap
import unittest

ROOT = Path(__file__).resolve().parents[3]
WORKFLOWS = sorted((ROOT / '.github/workflows').glob('*.yml'))
OPS_SCRIPTS = sorted((ROOT / 'scripts/ops').glob('*.sh'))
CERT = ROOT / '.github/certs/ops-evidence.crt'

RISKY = [
    re.compile(r'\b(docker|compose)\b.*\blogs\b'),
    re.compile(r'\bcompose\b.*\bconfig\b'),
    re.compile(r'\bprintenv\b'),
    re.compile(r'^\s*(env|set)\s*$'),
    re.compile(r'\b(psql|pg_dump)\b'),
    re.compile(r'\bcat\s+\S*\.env\b'),
]
SAFE = [
    re.compile(r'--quiet\b'),                       # validity check only
    re.compile(r'\$\('),                             # captured into a variable or a count
    re.compile(r'\|\s*(grep\s+-\w*c|wc\s+-l)'),      # counted, not printed
    re.compile(r'(?<!2)>\s*"?\$?\w*[/"]'),            # stdout written to a file (2> is stderr only)
]
BEGIN, END = '# >>> encrypted', '# <<< encrypted'


def risky_lines(path):
    """Risky commands outside an encrypted section, as (line number, text)."""
    found, inside, pending = [], False, None
    lines = path.read_text().splitlines()
    for number, line in enumerate(lines, 1):
        text = line.strip()
        if pending:  # shell continuation: judge the whole command, wherever its redirect is
            start, text = pending[0], pending[1] + ' ' + text
            pending = None
        else:
            start = number
        if text.endswith('\\') and not text.startswith('#'):
            pending = (start, text[:-1].rstrip())
            continue
        if text == BEGIN:
            inside = True
            continue
        if text == END:
            inside = False
            rest = '\n'.join(lines[number:number + 5])
            if 'openssl cms -encrypt' not in rest:
                found.append((number, 'encrypted section is not followed by openssl cms -encrypt'))
            continue
        if inside or not text or text.startswith('#'):
            continue
        if any(p.search(text) for p in RISKY) and not any(p.search(text) for p in SAFE):
            found.append((start, text))
    if inside:
        found.append((len(lines), 'encrypted section is never closed'))
    return found


def block_after(text, marker):
    """The YAML block scalar that follows the line containing marker, dedented."""
    lines = text.splitlines()
    start = next(i for i, line in enumerate(lines) if marker in line)
    indent = len(lines[start]) - len(lines[start].lstrip())
    body = []
    for line in lines[start + 1:]:
        if line.strip() and len(line) - len(line.lstrip()) <= indent:
            break
        body.append(line)
    return textwrap.dedent('\n'.join(body)).strip() + '\n'


def upload_paths(text):
    paths, lines = [], text.splitlines()
    for i, line in enumerate(lines):
        if 'uses: actions/upload-artifact' not in line:
            continue
        in_path = False
        for follow in lines[i + 1:]:
            stripped = follow.strip()
            if stripped.startswith('- '):
                break
            if re.match(r'^[\w-]+:', stripped):
                value = stripped.split(':', 1)[1].strip()
                in_path = stripped.startswith('path:') and value in ('|', '>')
                if stripped.startswith('path:') and not in_path:
                    paths.append(value)
            elif in_path and stripped:
                paths.append(stripped)
    return paths


class PublicOutputTests(unittest.TestCase):
    def test_risky_commands_are_captured_counted_or_encrypted(self):
        for path in WORKFLOWS + OPS_SCRIPTS:
            with self.subTest(path=path.name):
                self.assertEqual(risky_lines(path), [])

    def test_detector_flags_plain_output(self):
        with tempfile.TemporaryDirectory() as directory:
            sample = Path(directory) / 'sample.yml'
            sample.write_text('run: |\n  docker compose logs app --tail 200\n  docker compose config | head\n'
                              '  docker compose logs app 2>/dev/null\n  docker compose logs app > /dev/null\n')
            self.assertEqual([n for n, _ in risky_lines(sample)], [2, 3, 4])
            sample.write_text('run: |\n  # >>> encrypted\n  docker compose logs app > "$work/x"\n  # <<< encrypted\n  echo done\n')
            self.assertEqual([t for _, t in risky_lines(sample)],
                             ['encrypted section is not followed by openssl cms -encrypt'])
            sample.write_text('run: |\n  docker exec db \\\n    psql -At \\\n    < q.sql > "$work/out.json"\n  docker exec db \\\n    psql -At\n')
            self.assertEqual([n for n, _ in risky_lines(sample)], [5])

    def test_staging_and_production_artifacts_are_ciphertext(self):
        for name in ['deploy-staging.yml', 'deploy.yml']:
            text = (ROOT / '.github/workflows' / name).read_text()
            for value in upload_paths(text):
                with self.subTest(workflow=name, path=value):
                    self.assertTrue(value.endswith('.cms'), value)

    def test_other_peoples_actions_are_pinned_to_a_commit(self):
        """They receive the server key, and whoever owns the action can move a tag. actions/* are GitHub's own."""
        for path in [*WORKFLOWS, *sorted((ROOT / '.github/actions').glob('*/action.yml'))]:
            for used in re.findall(r'^\s*(?:-\s*)?uses:\s*(\S+)', path.read_text(), re.M):
                if not used.startswith(('actions/', './')):
                    self.assertRegex(used, r'@[0-9a-f]{40}$', f'{path.name}: {used}')

    def test_no_seed_passwords_in_workflows(self):
        for path in WORKFLOWS:
            with self.subTest(path=path.name):
                self.assertNotIn('password123', path.read_text())

    def test_inline_certificate_matches_repository_copy(self):
        text = (ROOT / '.github/workflows/server-diagnose.yml').read_text()
        pem = re.search(r'-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----', text, re.S).group(0)
        inline = '\n'.join(line.strip() for line in pem.splitlines())
        self.assertEqual(inline, CERT.read_text().strip())


@unittest.skipUnless(shutil.which('openssl'), 'openssl is required')
class EncryptedOutputBehaviourTests(unittest.TestCase):
    CANARY = 'CANARY-7f3a'

    def fake_bin(self, root):
        binary = root / 'bin'
        binary.mkdir()
        (binary / 'docker').write_text(textwrap.dedent(f"""\
            #!/bin/bash
            case "$*" in
              "compose ps -a -q") echo cid1 ;;
              *RestartCount*) echo "/finsim-app-1 | running | restarts=0 | exit=0 | health=healthy" ;;
              inspect*) echo "/finsim-app-1 | {self.CANARY}-state" ;;
              "compose config --quiet") exit 0 ;;
              compose\\ logs*) echo "{self.CANARY}-log error happened"; echo ok ;;
              *) echo "{self.CANARY}-other" ;;
            esac
            """))
        (binary / 'curl').write_text(textwrap.dedent(f"""\
            #!/bin/bash
            case "$*" in *http_code*) printf 200 ;; *) echo "Set-Cookie: {self.CANARY}-cookie" ;; esac
            """))
        for tool in binary.iterdir():
            tool.chmod(0o755)
        return binary

    def test_diagnose_prints_status_and_ciphertext_only(self):
        script = block_after((ROOT / '.github/workflows/server-diagnose.yml').read_text(), 'script: |')
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            server = root / 'opt-finsim'
            server.mkdir()
            (server / 'last-deployed-sha').write_text(f'abc123\n{self.CANARY}\n')
            (server / f'{self.CANARY}.env').write_text('x')
            env = dict(os.environ, PATH=f'{self.fake_bin(root)}:{os.environ["PATH"]}')
            result = subprocess.run(['bash', '-c', script.replace('/opt/finsim', str(server))],
                                    capture_output=True, text=True, env=env, timeout=60)
        output = result.stdout + result.stderr
        self.assertNotIn(self.CANARY, output)
        self.assertIn('health=healthy', output)
        self.assertIn('== http status: 200', output)
        self.assertIn('== deployed sha: abc123', output)
        self.assertIn('== compose config: valid', output)
        self.assertIn('mentioning error/exception/fatal: 1', output)
        self.assertIn('OPS-EVIDENCE-BEGIN\n-----BEGIN CMS-----', output)

    def run_evidence_step(self, make_dirs):
        """Run the step the way Actions runs `run:` blocks (bash -e -o pipefail)."""
        text = (ROOT / '.github/workflows/deploy-staging.yml').read_text()
        script = block_after(text[text.index('- name: Encrypt Playwright failure evidence'):], 'run: |')
        directory = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, directory)
        work = Path(directory)
        (work / '.github/certs').mkdir(parents=True)
        shutil.copy(CERT, work / '.github/certs/ops-evidence.crt')
        for name in make_dirs:
            (work / name).mkdir()
            (work / name / 'page.txt').write_text(f'student {self.CANARY}\n' * 50)
        result = subprocess.run(['bash', '--noprofile', '--norc', '-eo', 'pipefail', '-c', script],
                                cwd=work, capture_output=True, text=True, timeout=60)
        return work, result

    def test_staging_failure_evidence_is_encrypted_before_upload(self):
        # Only test-results exists when Playwright fails before writing its HTML report.
        for dirs in (['test-results'], ['playwright-report', 'test-results']):
            with self.subTest(dirs=dirs):
                work, result = self.run_evidence_step(dirs)
                self.assertEqual(result.returncode, 0, result.stderr)
                evidence = work / 'evidence/playwright-evidence.cms'
                self.assertTrue(evidence.is_file())
                self.assertFalse((work / 'evidence/raw.tgz').exists())
                self.assertNotIn(self.CANARY.encode(), evidence.read_bytes())

    def test_no_evidence_is_not_an_error(self):
        work, result = self.run_evidence_step([])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((work / 'evidence/playwright-evidence.cms').exists())

if __name__ == '__main__':
    unittest.main()

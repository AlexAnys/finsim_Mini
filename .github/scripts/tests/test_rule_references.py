"""Rule files must point at things that exist and agree with the code that enforces them.

Agents follow AGENTS.md, CLAUDE.md, .claude/agents and agent_docs literally, so a path, script or
command that no longer exists sends them down a dead end, and a rule that drifts from the code
(required check names, core-change paths) says something the machine does not do.
"""
import json
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[3]
RULE_FILES = [ROOT / 'AGENTS.md', ROOT / '.github/AGENTS.md', ROOT / 'CLAUDE.md',
              ROOT / 'agent_docs/validation-routing.md', ROOT / 'agent_docs/deployment.md',
              *sorted((ROOT / '.claude/agents').glob('*.md')), *sorted((ROOT / '.claude/skills').glob('*/SKILL.md'))]
# Created at run time by .harness/scripts/task_state.py and scripts/dev/slot.py; ignored by git.
RUNTIME_PATHS = {'.harness/current-task.json', '.harness/records.jsonl', '.harness/state', '.harness/state/'}
PATH_SUFFIXES = ('.py', '.sh', '.md', '.ts', '.tsx', '.yml', '.yaml', '.json', '.mjs', '.toml', '.txt')


def code_spans(text):
    return re.findall(r'`([^`\n]+)`', text)


def repo_paths(text):
    for span in code_spans(text):
        token = span.strip().split()[0] if span.strip() else ''
        token = re.sub(r':\d+(-\d+)?$', '', token).rstrip('：:,，。')
        if not token or token.startswith(('/', '~', 'http', '$', '-', '.env', '@/')):
            continue
        if any(c in token for c in '<>*{}()|=') or '...' in token or '://' in token:
            continue
        # Only concrete files under an existing top-level directory: category names such as
        # `docs/` or `SKILL.md` in the classifier docs, git refs and repo slugs are not paths.
        first = token.split('/')[0]
        if '/' in token and token.endswith(PATH_SUFFIXES) and (ROOT / first).is_dir():
            yield token


def core_pattern():
    ci = (ROOT / '.github/workflows/ci.yml').read_text()
    return re.search(r"CORE_PATTERN='([^']+)'", ci).group(1)


def section(text, heading):
    start = text.index(heading)
    end = text.find('\n## ', start + len(heading))
    return text[start:end if end != -1 else len(text)]


class RuleReferenceTests(unittest.TestCase):
    def test_referenced_repository_paths_exist(self):
        for path in RULE_FILES:
            for token in repo_paths(path.read_text()):
                if token in RUNTIME_PATHS:
                    continue
                with self.subTest(file=path.relative_to(ROOT).as_posix(), path=token):
                    self.assertTrue((ROOT / token).exists() or (path.parent / token).exists(), token)

    def test_npm_scripts_exist(self):
        scripts = json.loads((ROOT / 'package.json').read_text())['scripts']
        for path in RULE_FILES:
            for name in re.findall(r'npm run ([\w:-]+)', path.read_text()):
                with self.subTest(file=path.name, script=name):
                    self.assertIn(name, scripts)

    def test_no_undefined_git_aliases(self):
        for path in RULE_FILES:
            with self.subTest(file=path.name):
                self.assertIsNone(re.search(r'git (nb|nw|syncmain)\b', path.read_text()))

    def test_required_check_names_agree(self):
        # A job reports under its key; a name of its own would leave the required check waiting forever.
        staging = (ROOT / '.github/workflows/deploy-staging.yml').read_text()
        self.assertRegex(staging, r'(?m)^  staging-deploy:$')
        self.assertNotRegex(staging, r'(?m)^    name:')
        # The production reuse check names them inline in deploy.yml or in release_gate.py.
        deploy = ''.join(path.read_text() for path in [ROOT / '.github/workflows/deploy.yml', ROOT / '.github/scripts/release_gate.py'] if path.exists())
        agents = (ROOT / 'AGENTS.md').read_text()
        for name in ['quality', 'staging-deploy']:
            with self.subTest(check=name):
                self.assertIn(f'"{name}"', deploy)
                self.assertIn(f'`{name}`', agents)

    def test_core_change_paths_agree_with_ci(self):
        pattern = core_pattern()
        listed = section((ROOT / 'AGENTS.md').read_text(), '## 四、core-change')
        bullets = [line for line in listed.splitlines() if line.startswith('- ')]
        for line in bullets:
            for token in code_spans(line.split(' — ')[0]):
                sample = token.replace('**', 'x/y.ts').replace('*', '.prod')
                with self.subTest(listed=token):
                    self.assertRegex(sample, pattern)
        for alternative in pattern.strip('^()').split('|'):
            readable = alternative.replace('.*', '*').replace('\\', '')
            with self.subTest(ci=readable):
                self.assertIn(readable, listed)

    def test_review_rules_sections_exist(self):
        for path in [ROOT / 'AGENTS.md', ROOT / '.github/AGENTS.md']:
            with self.subTest(file=path.relative_to(ROOT).as_posix()):
                self.assertIn('\n## Code Review Rules\n', path.read_text())


if __name__ == '__main__':
    unittest.main()

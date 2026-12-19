"""Feedback doorbell: who can ring it, what it may touch, and that its teacher list matches the inbox."""
from pathlib import Path
import re
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[3]
DOORBELL = ROOT / '.github/workflows/feedback-doorbell.yml'
INBOX = ROOT / '.github/workflows/feedback-inbox.yml'
DEPLOY = ROOT / '.github/workflows/deploy.yml'
SERVICE = ROOT / 'lib/services/feedback-doorbell.service.ts'


def load(path):
    data = yaml.safe_load(path.read_text())
    data['on'] = data.pop(True, data.get('on'))  # YAML 1.1 reads the key `on` as True
    return data


class FeedbackDoorbellTest(unittest.TestCase):
    def setUp(self):
        self.wf = load(DOORBELL)
        self.text = DOORBELL.read_text()

    def test_only_issue_edits_start_it(self):
        self.assertEqual(self.wf['on'], {'issues': {'types': ['edited']}})

    def test_only_the_owner_editing_the_labelled_issue_rings(self):
        condition = ' '.join(self.wf['jobs']['ring']['if'].split())
        self.assertIn('github.event.sender.login == github.repository_owner', condition)
        self.assertIn("contains(github.event.issue.labels.*.name, 'feedback-doorbell')", condition)
        self.assertIn('&&', condition)

    def test_github_token_gets_no_permissions(self):
        self.assertEqual(self.wf['permissions'], {})
        self.assertNotIn('permissions', self.wf['jobs']['ring'])

    def test_never_touches_the_server_or_feedback(self):
        for word in ['SERVER_HOST', 'SERVER_SSH_KEY', 'ssh-action', 'psql', 'checkout', 'client_payload']:
            self.assertNotIn(word, self.text)
        secrets = set(re.findall(r'secrets\.([A-Z_]+)', self.text))
        self.assertEqual(secrets, {'FEEDBACK_ROUTINE_FIRE_URL', 'FEEDBACK_ROUTINE_FIRE_TOKEN'})

    def test_does_not_print_the_key_or_the_response(self):
        steps = self.wf['jobs']['ring']['steps']
        script = '\n'.join(step.get('run', '') for step in steps)
        self.assertNotRegex(script, r'echo[^\n]*\$\{?FIRE_(TOKEN|URL)')
        self.assertIn('-o /dev/null', script)
        self.assertNotIn('set -x', script)
        self.assertIn("^https://api\\.anthropic\\.com/v1/claude_code/routines/trig_", script)

    def test_bursts_collapse_into_one_wake(self):
        self.assertEqual(self.wf['concurrency'], {'group': 'feedback-doorbell', 'cancel-in-progress': True})
        self.assertEqual(self.wf['jobs']['ring']['steps'][0]['run'].strip(), 'sleep 60')

    def test_teacher_list_matches_the_inbox(self):
        inbox = load(INBOX)['env']['INBOX_TEACHERS'].split(',')
        block = re.search(r'FEEDBACK_DOORBELL_TEACHERS[^=]*=\s*\[(.*?)\]', SERVICE.read_text(), re.S).group(1)
        doorbell = re.findall(r'"([0-9a-f]{64})"', block)
        self.assertTrue(doorbell)
        self.assertEqual(sorted(doorbell), sorted(inbox))

    def test_only_production_receives_the_github_key(self):
        deploy = DEPLOY.read_text()
        self.assertEqual(deploy.count('secrets.FEEDBACK_DOORBELL_GH_TOKEN'), 1)
        compose = (ROOT / 'docker-compose.yml').read_text()
        self.assertIn('FEEDBACK_DOORBELL_GH_TOKEN=${FEEDBACK_DOORBELL_GH_TOKEN:-}', compose)
        self.assertNotIn('FEEDBACK_DOORBELL', (ROOT / 'docker-compose.staging.yml').read_text())
        for path in (ROOT / '.github/workflows').glob('*.yml'):
            if path.name not in {'deploy.yml', 'feedback-doorbell.yml'}:
                self.assertNotIn('FEEDBACK_DOORBELL', path.read_text(), path.name)


if __name__ == '__main__':
    unittest.main()

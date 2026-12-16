"""merge-gate decides which PRs may merge without the owner during the tier-1 trial (2026-12-16)."""
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location('merge_gate', ROOT / '.github/scripts/merge_gate.py')
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)

TEST = {'filename': 'tests/quiz.service.test.ts', 'status': 'modified', 'patch': '@@ -1,2 +1,4 @@\n a\n+it("keeps score", () => {\n+});\n b'}


def code(name, *added, removed=(), status='modified'):
    lines = ['@@ -1,%d +1,%d @@' % (len(removed) + 1, len(added) + 1), ' context']
    lines += ['-' + line for line in removed] + ['+' + line for line in added]
    return {'filename': name, 'status': status, 'patch': '\n'.join(lines)}


def tier(title, files, labels=(), catalog=None):
    return gate.classify(title, list(labels), files, catalog)


class TitleTests(unittest.TestCase):
    def test_allowed_types(self):
        for title in ['fix(quiz): 修复计时', 'refactor: 拆分', 'style(ui): 对齐', 'feat(card): 试做', 'test: 补用例',
                      'docs: 改说明', 'perf: 少查一次', 'ui: 间距']:
            with self.subTest(title=title):
                self.assertIsNone(gate.title_type(title)[1])

    def test_revert_title(self):
        self.assertEqual(gate.title_type('Revert "feat(card): 试做 (#80)"'), ('revert', None))

    def test_other_types_and_breaking_changes_wait_for_owner(self):
        for title in ['chore: 升级依赖', 'ci: 改流程', '修复计时', 'feat!: 改接口']:
            with self.subTest(title=title):
                self.assertIsNotNone(gate.title_type(title)[1])


class ClassifyTests(unittest.TestCase):
    def test_bug_fix_with_test_is_tier_one(self):
        result = tier('fix(quiz): 修复计时', [code('components/quiz/timer.tsx', 'const x = 1;'), TEST])
        self.assertEqual((result['tier'], result['category']), (1, '带测试的问题修复'))

    def test_bug_fix_without_test_waits(self):
        result = tier('fix(quiz): 修复计时', [code('components/quiz/timer.tsx', 'const x = 1;')])
        self.assertEqual(result['tier'], 2)
        self.assertIn('问题修复没有带测试', result['reasons'])

    def test_red_paths(self):
        for name in ['.github/workflows/ci.yml', 'AGENTS.md', 'lib/auth/guards.ts', 'prisma/schema.prisma',
                     'lib/services/grading.service.ts', 'lib/metrics/scores.ts', 'lib/ai/prompts/x.md',
                     'lib/services/ai.service.ts', 'package.json', 'scripts/ops/deploy-release.sh', 'Dockerfile',
                     'app/(auth)/login/page.tsx', 'lib/student-card/rows.ts', 'app/api/cron/route.ts',
                     'components/grades/score-badge.tsx', 'lib/services/submission.service.ts', 'tests/e2e/infra/page-sweep.ts']:
            with self.subTest(path=name):
                self.assertEqual(tier('refactor: x', [code(name, 'x')])['tier'], 2)

    def test_access_named_tests_are_not_red(self):
        files = [code('components/course/list.tsx', 'x'), code('tests/assert-course-access.test.ts', 'it("a", () => {});')]
        self.assertEqual(tier('fix: x', files)['tier'], 1)

    def test_renamed_from_a_red_path_waits(self):
        entry = code('lib/helpers/guards.ts', 'x')
        entry['previous_filename'] = 'lib/auth/guards.ts'
        self.assertEqual(tier('refactor: x', [entry])['tier'], 2)

    def test_red_lines_in_ordinary_files(self):
        for line in ['const r = await requireRole(["teacher"]);', 'await prisma.task.deleteMany({ where });',
                     'await tx.submission.updateMany({})', 'await aiGenerateText({ feature })', 'await prisma.$executeRaw`x`']:
            with self.subTest(line=line):
                self.assertEqual(tier('refactor: x', [code('app/api/tasks/route.ts', line)])['tier'], 2)
        removed_guard = code('app/api/tasks/route.ts', 'x', removed=['await requireAuth();'])
        self.assertEqual(tier('refactor: x', [removed_guard])['tier'], 2)

    def test_red_lines_inside_tests_are_fine(self):
        files = [code('components/x.tsx', 'x'), code('tests/x.test.ts', 'await prisma.task.deleteMany();', 'it("a", () => {});')]
        self.assertEqual(tier('fix: x', files)['tier'], 1)

    def test_weakened_tests_block(self):
        cases = [
            {'filename': 'tests/old.test.ts', 'status': 'removed', 'patch': '@@ -1 +0,0 @@\n-it("a", () => {});'},
            code('tests/a.test.ts', 'x', removed=['it("a", () => {});', 'it("b", () => {});']),
            code('tests/a.test.ts', 'it.skip("a", () => {});'),
            code('tests/e2e/a.spec.ts', 'test.only("a", async () => {});'),
        ]
        for entry in cases:
            with self.subTest(entry=entry['patch']):
                result = tier('refactor: x', [entry])
                self.assertEqual((result['tier'], result['blocking']), (2, True))

    def test_renamed_test_case_is_not_fewer(self):
        entry = code('tests/a.test.ts', 'it("new name", () => {});', removed=['it("old name", () => {});'])
        self.assertEqual(tier('test: x', [entry])['tier'], 1)

    def test_labels_push_to_tier_two(self):
        for label in ['teacher-feedback', 'needs-owner']:
            with self.subTest(label=label):
                self.assertEqual(tier('style: x', [code('components/x.tsx', 'x')], [label])['tier'], 2)

    def test_hidden_patch_waits(self):
        self.assertEqual(tier('refactor: x', [{'filename': 'components/big.tsx', 'status': 'modified'}])['tier'], 2)

    def test_new_feature_must_be_off_by_default(self):
        off = code('lib/features/registry.ts', '  {', '    key: "case_board",', '    name: "案例板",')
        self.assertEqual(tier('feat(board): 案例板', [off, code('components/board.tsx', 'x')])['tier'], 1)
        on = code('lib/features/registry.ts', '    key: "case_board",', '    defaultRollout: "all",')
        self.assertIn('新功能默认对所有人打开', tier('feat: x', [on])['reasons'])
        gated = code('app/teacher/page.tsx', 'if (await isFeatureEnabled("student_card", id)) {')
        self.assertEqual(tier('feat: x', [gated])['tier'], 1)
        self.assertIn('新功能看不出默认关闭（没有新开关，也没有按开关判断）',
                      tier('feat: x', [code('components/board.tsx', 'x')])['reasons'])

    CATALOG = '\n'.join([
        'const FEATURES = [',
        '  { key: "plain", name: "a", area: "teacher", tier: "standard", roles: T,',
        '    entries: [{ place: "sidebar", label: "a", order: 10 }] },',
        '  { key: "board", name: "b", area: "teacher", tier: "experiment", roles: T, flag: "board",',
        '    entries: [{ place: "sidebar", label: "b", order: 20 }] },',
        '];',
    ])

    def test_catalog_entries_need_a_flag(self):
        flagged = {'filename': 'lib/features/catalog.ts', 'status': 'modified',
                   'patch': '@@ -4,1 +4,2 @@\n   { key: "board", name: "b", area: "teacher", tier: "experiment", roles: T, flag: "board",\n'
                            '+    entries: [{ place: "sidebar", label: "b", order: 20 }] },'}
        self.assertEqual(tier('feat: x', [flagged], catalog=self.CATALOG)['tier'], 1)
        plain = {'filename': 'lib/features/catalog.ts', 'status': 'modified',
                 'patch': '@@ -2,1 +2,2 @@\n   { key: "plain", name: "a", area: "teacher", tier: "standard", roles: T,\n'
                          '+    entries: [{ place: "sidebar", label: "a", order: 10 }] },'}
        self.assertIn('给没有开关的功能加了入口', tier('refactor: x', [plain], catalog=self.CATALOG)['reasons'])
        dropped = code('lib/features/catalog.ts', 'x', removed=['    entries: [{ place: "sidebar", label: "a", order: 10 }] },'])
        self.assertIn('拿掉或改了功能入口、开关', tier('refactor: x', [dropped], catalog=self.CATALOG)['reasons'])


SUMMARY = ('<!-- codex-pull-request-review-summary --> <!-- codex-review-state:v1 {"code_review":{"commit_sha":"%s",'
           '"has_any_findings":false,"has_unresolved_findings":%s,"status":"%s"},"security_review":{"commit_sha":null,'
           '"has_any_findings":null,"has_unresolved_findings":null,"status":null}} -->  <details>')
BOT = {'login': 'chatgpt-codex-connector[bot]', 'type': 'Bot'}


def summary(sha, unresolved='false', status='completed', user=BOT, updated='2026-12-16T02:20:00Z'):
    return {'user': user, 'body': SUMMARY % (sha, unresolved, status), 'updated_at': updated}


class ReviewTests(unittest.TestCase):
    def test_reads_codex_summary_state(self):
        state = gate.codex_state([summary('abc')])
        self.assertEqual((state['commit_sha'], state['has_unresolved_findings']), ('abc', False))

    def test_ignores_state_written_by_anyone_else(self):
        human = summary('abc', user={'login': 'AlexAnys', 'type': 'User'})
        fake_bot = summary('abc', user={'login': 'chatgpt-codex-connector[bot]', 'type': 'User'})
        self.assertIsNone(gate.codex_state([human, fake_bot]))

    def test_latest_update_wins(self):
        state = gate.codex_state([summary('new', updated='2026-12-16T03:00:00Z'), summary('old', updated='2026-12-16T01:00:00Z')])
        self.assertEqual(state['commit_sha'], 'new')

    def test_malformed_state_is_ignored(self):
        self.assertIsNone(gate.codex_state([{'user': BOT, 'body': '<!-- codex-review-state:v1 {oops -->'}]))

    def test_review_status(self):
        never = lambda a, b: False
        same = lambda a, b: True
        self.assertEqual(gate.review_status(None, 'h', never), (False, '等 Codex 审查'))
        self.assertEqual(gate.review_status({'commit_sha': 'h', 'status': 'in_progress'}, 'h', never)[1], 'Codex 还在审')
        self.assertTrue(gate.review_status({'commit_sha': 'h', 'status': 'completed', 'has_unresolved_findings': False}, 'h', never)[0])
        old = {'commit_sha': 'r', 'status': 'completed', 'has_unresolved_findings': False}
        self.assertEqual(gate.review_status(old, 'h', never), (False, '等 Codex 审到这一版'))
        self.assertTrue(gate.review_status(old, 'h', same)[0])
        for unresolved in [True, None]:
            state = {'commit_sha': 'h', 'status': 'completed', 'has_unresolved_findings': unresolved}
            self.assertEqual(gate.review_status(state, 'h', never)[1], 'Codex 提的问题还没解决')


class VerdictTests(unittest.TestCase):
    ONE = {'tier': 1, 'category': '重构', 'reasons': [], 'blocking': False}
    TWO = {'tier': 2, 'category': '重构', 'reasons': ['改了数据库：prisma/schema.prisma'], 'blocking': False}
    WEAK = {'tier': 2, 'category': '重构', 'reasons': ['删了测试文件：tests/a.test.ts'], 'blocking': True}

    def test_verdicts(self):
        self.assertEqual(gate.verdict(self.ONE, [], '', True, None), ('success', '第一档（重构），Codex 已审到这一版'))
        self.assertEqual(gate.verdict(self.ONE, [], '', False, '等 Codex 审到这一版'), ('pending', '等 Codex 审到这一版'))
        self.assertEqual(gate.verdict(self.TWO, [], '', True, None)[0], 'pending')
        self.assertEqual(gate.verdict(self.WEAK, [], '', True, None)[0], 'failure')

    def test_owner_approval_needs_label_and_recorded_permission(self):
        self.assertEqual(gate.verdict(self.TWO, ['owner-approved'], '', True, None)[0], 'pending')
        body = '合并许可：负责人 12-16 08:54Z 在项目聊天同意'
        self.assertEqual(gate.verdict(self.TWO, ['owner-approved'], body, True, None),
                         ('success', '负责人已同意，Codex 已审到这一版'))
        self.assertEqual(gate.verdict(self.TWO, ['owner-approved'], body, False, '等 Codex 审查')[0], 'pending')

    def test_auto_merge_is_turned_off_unless_the_gate_holds_it(self):
        self.assertTrue(gate.keep_auto_merge('success', 1, False, False))
        self.assertFalse(gate.keep_auto_merge('pending', 1, False, False))
        self.assertTrue(gate.keep_auto_merge('pending', 1, False, True))
        self.assertFalse(gate.keep_auto_merge('pending', 2, False, True))
        self.assertTrue(gate.keep_auto_merge('pending', 2, True, True))
        self.assertFalse(gate.keep_auto_merge('failure', 2, False, True))


class SameChangeTests(unittest.TestCase):
    """Catching up with main keeps a review; main editing next to the PR's lines asks for a new one."""

    def test_patch_identity_across_update_branch(self):
        old = os.getcwd()
        with tempfile.TemporaryDirectory() as tmp:
            os.chdir(tmp)
            try:
                git = lambda *a: subprocess.run(['git', *a], check=True, capture_output=True, text=True).stdout.strip()
                git('init', '-q', '-b', 'main')
                git('config', 'user.email', 't@t'); git('config', 'user.name', 't')
                Path('f.txt').write_text(''.join(f'{i}\n' for i in range(1, 31)))
                git('add', 'f.txt'); git('commit', '-qm', 'base')
                git('switch', '-qc', 'pr')
                edit = lambda old_line, new_line: Path('f.txt').write_text(Path('f.txt').read_text().replace(f'\n{old_line}\n', f'\n{new_line}\n'))
                edit(15, '15 pr'); git('commit', '-qam', 'pr'); reviewed = git('rev-parse', 'HEAD')
                git('switch', '-q', 'main'); edit(2, '2 main'); git('commit', '-qam', 'far')
                git('switch', '-q', 'pr'); git('merge', '-q', '--no-edit', 'main'); caught_up = git('rev-parse', 'HEAD')
                git('update-ref', 'refs/remotes/origin/main', 'main')
                self.assertTrue(gate.same_net_change(reviewed, caught_up))
                git('switch', '-q', 'pr'); edit(20, '20 more'); git('commit', '-qam', 'more')
                self.assertFalse(gate.same_net_change(reviewed, git('rev-parse', 'HEAD')))
            finally:
                os.chdir(old)


class WorkflowTests(unittest.TestCase):
    TEXT = (ROOT / '.github/workflows/merge-gate.yml').read_text()

    def test_runs_trusted_copy_only(self):
        self.assertIn('pull_request_target:', self.TEXT)
        self.assertNotRegex(self.TEXT, r'(?m)^  pull_request:')
        self.assertNotIn('refs/pull', self.TEXT)
        self.assertNotIn('head.sha', self.TEXT)
        self.assertIn('ref: main', self.TEXT)
        self.assertIn('persist-credentials: false', self.TEXT)
        self.assertIn('python3 .github/scripts/merge_gate.py', self.TEXT)

    def test_reacts_to_codex_and_auto_merge(self):
        for needle in ['issue_comment:', 'auto_merge_enabled', 'chatgpt-codex-connector[bot]', 'repository_dispatch:']:
            self.assertIn(needle, self.TEXT)
        self.assertIn(gate.CODEX, self.TEXT)

    def test_rules_name_the_labels_and_status(self):
        agents = (ROOT / 'AGENTS.md').read_text()
        for name in [gate.CONTEXT, gate.OWNER_APPROVED, gate.NEEDS_OWNER, gate.TEACHER_FEEDBACK, *gate.TIER_LABELS.values()]:
            with self.subTest(name=name):
                self.assertIn(name, agents)


if __name__ == '__main__':
    unittest.main()

"""merge-gate decides which PRs may merge without the owner during the tier-1 trial (2026-12-16)."""
import contextlib
import importlib.util
import io
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location('merge_gate', ROOT / '.github/scripts/merge_gate.py')
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)

TEST = {'filename': 'tests/quiz.service.test.ts', 'status': 'modified', 'patch': '@@ -1,2 +1,4 @@\n a\n+it("keeps score", () => {\n+});\n b'}


def code(name, *added, removed=(), status='modified'):
    lines = ['@@ -1,%d +1,%d @@' % (len(removed) + 1, len(added) + 1), ' context']
    lines += ['-' + line for line in removed] + ['+' + line for line in added]
    return {'filename': name, 'status': status, 'patch': '\n'.join(lines)}


REGISTRY = '\n'.join([
    'const DEFINITIONS = [',
    '  {', '    key: "student_card",', '    defaultRollout: "all",', '    name: "作答卡",', '  },',
    '  {', '    key: "board",', '    name: "案例板",', '  },',
    '  {', '    key: "case_board",', '    name: "新案例板",', '  },',
    '] as const;',
])


def tier(title, files, labels=(), catalog=None, registry=REGISTRY):
    return gate.classify(title, list(labels), files, catalog, registry)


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
                self.assertGreaterEqual(tier('refactor: x', [code(name, 'x')])['tier'], 2)

    def test_access_named_tests_are_not_red(self):
        files = [code('components/course/list.tsx', 'x'), code('tests/assert-course-access.test.ts', 'it("a", () => {});')]
        self.assertEqual(tier('fix: x', files)['tier'], 1)

    def test_renamed_from_a_red_path_waits(self):
        entry = code('lib/helpers/guards.ts', 'x')
        entry['previous_filename'] = 'lib/auth/guards.ts'
        self.assertGreaterEqual(tier('refactor: x', [entry])['tier'], 2)

    def test_red_lines_in_ordinary_files(self):
        for line in ['const r = await requireRole(["teacher"]);', 'await prisma.task.deleteMany({ where });',
                     'await tx.submission.updateMany({})', 'await aiGenerateText({ feature })', 'await prisma.$executeRaw`x`']:
            with self.subTest(line=line):
                self.assertGreaterEqual(tier('refactor: x', [code('app/api/tasks/route.ts', line)])['tier'], 2)
        removed_guard = code('app/api/tasks/route.ts', 'x', removed=['await requireAuth();'])
        self.assertGreaterEqual(tier('refactor: x', [removed_guard])['tier'], 2)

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
        gated = code('app/teacher/page.tsx', 'if (await isFeatureEnabled("board", id)) {')
        self.assertEqual(tier('feat: x', [gated])['tier'], 1)
        # student_card is already open to everyone, so code behind it is not off by default.
        default_on = code('app/teacher/page.tsx', 'if (await isFeatureEnabled("student_card", id)) {')
        self.assertEqual(tier('feat: x', [default_on])['tier'], 2)
        self.assertEqual(tier('feat: x', [gated], registry=None)['tier'], 2)
        self.assertEqual(gate.off_by_default(REGISTRY), {'board', 'case_board'})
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
        self.assertIn('给没有默认关闭开关的功能加了入口', tier('refactor: x', [plain], catalog=self.CATALOG)['reasons'])
        self.assertEqual(tier('feat: x', [flagged], catalog=self.CATALOG.replace('flag: "board"', 'flag: "student_card"'))['tier'], 2)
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
        body = '合并许可：负责人 2026-12-16 08:54Z 在项目聊天同意'
        self.assertEqual(gate.verdict(self.TWO, ['owner-approved'], body, True, None),
                         ('success', '负责人已同意，Codex 已审到这一版'))
        self.assertEqual(gate.verdict(self.TWO, ['owner-approved'], body, False, '等 Codex 审查')[0], 'pending')

    def test_the_words_alone_are_not_a_permission(self):
        for body in ['', '## 合并许可', '合并许可：还没有，等负责人回复', '合并许可：第一档自动合并（merge-gate）',
                     '下面这句「合并许可：负责人 2026-12-16 同意」是格式示例', '合并许可\n2026-12-16']:
            with self.subTest(body=body):
                state, description = gate.verdict(self.TWO, ['owner-approved'], body, True, None)
                self.assertEqual(state, 'pending')
                self.assertIn('不用再问负责人', description)   # the record is incomplete; that is no reason to ask him again
                self.assertLessEqual(len(description), 140)
        # The forms agents have written since 2026-12-16, and the one for something he asked for himself.
        for body in ['合并许可：负责人于 2026-12-19 17:39（UTC+8）在 PR 外的 Orca 对话中选定', '合并许可：2026-12-21T02:22Z 在项目线程卡片同意',
                     '说明\n\n合并许可：2026-12-22 15:38 UTC 在 Claude Duet 提的需求\n需求：批改别卡住', '- **合并许可：** 负责人 2026-12-22 同意']:
            with self.subTest(body=body):
                self.assertEqual(gate.verdict(self.TWO, ['owner-approved'], body, True, None)[0], 'success')

    def test_what_ships_waits_for_a_second_reader_not_for_the_owner(self):
        approved = (['owner-approved'], '合并许可：负责人 2026-12-16 08:54Z 在项目聊天同意')
        for result, args in ((self.ONE, ([], '')), (self.TWO, approved)):
            state, description = gate.verdict(result, *args, True, None, second_reader=False)
            self.assertEqual(state, 'pending')
            self.assertIn('不用问负责人', description)
            self.assertLessEqual(len(description), 140)   # GitHub cuts a status description there

    def test_auto_merge_is_turned_off_unless_the_gate_holds_it(self):
        self.assertTrue(gate.keep_auto_merge('success', 1, False, False))
        self.assertFalse(gate.keep_auto_merge('pending', 1, False, False))
        self.assertTrue(gate.keep_auto_merge('pending', 1, False, True))
        self.assertFalse(gate.keep_auto_merge('pending', 2, False, True))
        self.assertTrue(gate.keep_auto_merge('pending', 2, True, True))
        self.assertFalse(gate.keep_auto_merge('failure', 2, False, True))


class GateSelfTests(unittest.TestCase):
    BODY = '合并许可：负责人 12-16 在项目聊天同意'

    def test_changing_the_gates_own_files_is_marked(self):
        for name in ['.github/workflows/merge-gate-relay.yml', '.github/workflows/merge-gate.yml', '.github/scripts/merge_gate.py']:
            with self.subTest(name=name):
                result = gate.classify('fix: relay', [], [code(name, 'x'), TEST])
                self.assertEqual(result['tier'], 3)
                self.assertTrue(result['gate_self'])
        renamed = dict(code('.github/workflows/other.yml', 'x'), previous_filename='.github/workflows/merge-gate-relay.yml')
        self.assertTrue(gate.classify('fix: relay', [], [renamed, TEST])['gate_self'])
        self.assertFalse(gate.classify('fix: ci', [], [code('.github/workflows/ci.yml', 'x'), TEST])['gate_self'])
        self.assertFalse(gate.classify('fix: a', [], [code('lib/a.ts', 'x'), TEST])['gate_self'])

    def test_approved_but_never_auto_merged(self):
        result = gate.classify('fix: relay', ['owner-approved'], [code('.github/workflows/merge-gate-relay.yml', 'x'), TEST])
        # Changing the gate is tier 3: an agent-recorded approval is not enough, the owner's own label is.
        self.assertEqual(gate.verdict(result, ['owner-approved'], self.BODY, True, None)[0], 'pending')
        state, description = gate.verdict(result, ['owner-approved'], self.BODY, True, None, owner_ok=True)
        self.assertEqual(state, 'success')
        self.assertIn('不自动合并', description)
        self.assertLessEqual(len(description), 140)
        self.assertFalse(gate.keep_auto_merge('success', 2, True, True, True))
        self.assertFalse(gate.keep_auto_merge('success', 2, True, False, True))
        self.assertTrue(gate.keep_auto_merge('success', 2, True, True, False))

    def test_rules_say_how_to_revoke_and_merge_by_hand(self):
        agents = (ROOT / 'AGENTS.md').read_text()
        self.assertIn('撤回同意', agents)
        self.assertIn('merge-gate*.yml', agents)


def event(kind, label, login='AlexAnys', app=None, at='2026-12-18T10:00:00Z', user_type='User'):
    return {'event': kind, 'label': {'name': label}, 'actor': {'login': login, 'type': user_type},
            'performed_via_github_app': {'slug': app} if app else None, 'created_at': at}


GATE_BOT = 'github-actions[bot]'


class TierThreeTests(unittest.TestCase):
    """Rule 1: only the gate's own decision files are tier 3 by path; the reviewer labels the rest."""

    def test_only_the_gates_own_files_are_tier_three(self):
        for name in ['.github/scripts/merge_gate.py', '.github/workflows/merge-gate.yml', '.github/workflows/merge-gate-relay.yml']:
            with self.subTest(path=name):
                self.assertEqual(tier('refactor: x', [code(name, 'x'), TEST])['tier'], 3)

    def test_grading_auth_data_ai_and_rules_are_tier_two(self):
        for name in ['lib/services/grading.service.ts', 'lib/metrics/scores.ts', 'components/grades/score-badge.tsx',
                     'lib/services/release.service.ts', 'lib/auth/guards.ts', 'app/(auth)/login/page.tsx', 'lib/x/permission.ts',
                     'prisma/schema.prisma', 'prisma/migrations/20261218_x/migration.sql', 'lib/ai/prompts/x.md',
                     'app/api/cron/route.ts', '.github/workflows/ci.yml', '.github/scripts/change_policy.py',
                     'AGENTS.md', '.github/AGENTS.md', 'CLAUDE.md', 'package.json', 'Dockerfile', '.harness/spec.md']:
            with self.subTest(path=name):
                self.assertEqual(tier('refactor: x', [code(name, 'x'), TEST])['tier'], 2)

    def test_red_lines_are_tier_two(self):
        for line in ['const r = await requireRole(["teacher"]);', 'await prisma.task.deleteMany({ where });',
                     'await aiGenerateText({ feature })']:
            with self.subTest(line=line):
                self.assertEqual(tier('refactor: x', [code('app/api/tasks/route.ts', line)])['tier'], 2)

    def test_highest_reason_wins(self):
        result = tier('chore: x', [code('package.json', 'x'), code('.github/scripts/merge_gate.py', 'x')])
        self.assertEqual(result['tier'], 3)

    def test_very_large_pr_is_tier_two(self):
        files = [code(f'components/x{i}.tsx', 'x') for i in range(gate.LARGE_PR)] + [TEST]
        self.assertEqual(tier('refactor: x', files)['tier'], 2)
        self.assertEqual(tier('refactor: x', files[:5])['tier'], 1)
        # The files API stops at 3000 files; the PR's own count is used when it is larger.
        self.assertEqual(gate.classify('refactor: x', [], files[:5], None, REGISTRY, changed_files=4000)['tier'], 2)

    def test_reviewer_label_raises_grading_to_tier_three(self):
        result = tier('fix: x', [code('lib/services/grading.service.ts', 'x'), TEST])
        raised = gate.apply_tier_labels(result, ['tier-3'], [event('labeled', 'tier-3', login='AlexAnys', app='claude')])
        self.assertEqual(raised['tier'], 3)


class LabelTests(unittest.TestCase):
    """Rule 2: tier labels only raise the tier; a lower label is ignored and flagged."""
    ONE = {'tier': 1, 'category': '重构', 'reasons': [], 'blocking': False, 'gate_self': False}
    THREE = {'tier': 3, 'category': '重构', 'reasons': ['改了数据库：prisma/schema.prisma'], 'blocking': False, 'gate_self': False}

    def test_agent_or_owner_label_raises(self):
        for label, expected in [('tier-2', 2), ('tier-3', 3), ('needs-owner', 2)]:
            with self.subTest(label=label):
                timeline = [event('labeled', label, app='claude')]
                result = gate.apply_tier_labels(self.ONE, [label], timeline)
                self.assertEqual(result['tier'], expected)
                self.assertTrue(result['reasons'])

    def test_lower_label_is_ignored_and_flagged(self):
        result = gate.apply_tier_labels(self.THREE, ['tier-1'], [event('labeled', 'tier-1', app='claude')])
        self.assertEqual(result['tier'], 3)
        self.assertTrue(any('tier-1' in reason and '忽略' in reason for reason in result['reasons']))

    def test_removing_a_raise_does_not_lower(self):
        timeline = [event('labeled', 'tier-3', at='2026-12-18T09:00:00Z'), event('unlabeled', 'tier-3', app='claude')]
        self.assertEqual(gate.apply_tier_labels(self.ONE, [], timeline)['tier'], 3)

    def test_the_gates_own_labels_do_not_stick(self):
        timeline = [event('labeled', 'tier-3', login=GATE_BOT, user_type='Bot')]
        self.assertEqual(gate.apply_tier_labels(self.ONE, ['tier-3'], timeline)['tier'], 1)

    def test_tier_three_label_exists(self):
        self.assertEqual(gate.TIER_LABELS[3], 'tier-3')


HEAD = 'a' * 40
OLD = 'b' * 40


def line(channel='Claude Duet', sha=HEAD, when='2026-12-18 15:20 UTC'):
    return f'合并许可：{when} 在{channel}同意，版本 {sha}'


class OwnerConsentTests(unittest.TestCase):
    """Rule 3: tier 3 needs the owner's consent to this version: the owner's own label or a recorded consent line."""
    RUNS = [{'path': '.github/workflows/ci.yml', 'created_at': '2026-12-18T08:00:00Z', 'head_sha': OLD, 'pull_requests': [{'number': 80}]},
            {'path': '.github/workflows/ci.yml', 'created_at': '2026-12-18T11:00:00Z', 'head_sha': HEAD, 'pull_requests': [{'number': 80}]},
            {'path': '.github/workflows/merge-gate-relay.yml', 'created_at': '2026-12-18T09:30:00Z', 'head_sha': 'c' * 40,
             'pull_requests': [{'number': 80}]},
            {'path': '.github/workflows/ci.yml', 'created_at': '2026-12-18T09:00:00Z', 'head_sha': 'd' * 40, 'pull_requests': [{'number': 81}]}]
    never = staticmethod(lambda a, b: False)
    caught_up = staticmethod(lambda a, b: True)

    def label(self, *events, labels=('tier-3-owner-ok',)):
        return gate.label_consent(list(labels), list(events), self.RUNS, 80)

    def test_well_formed_lines(self):
        for text in [line(), line('Claude Code 权限确认'), line('GitHub'), line(when='2026-12-18T15:20:00Z'),
                     f'合并许可：2026-12-18 15:20 UTC 在飞书同意，见 finsim-feedback#12，版本 {HEAD}',
                     f'说明\n\n合并许可：2026-12-18 15:20 UTC 在 Claude Duet 同意，版本 {HEAD}\n\n🤖']:
            with self.subTest(text=text):
                self.assertEqual(gate.consent_lines(text), [HEAD])

    def test_malformed_or_missing_lines_do_not_count(self):
        for text in ['', '合并许可：负责人 12-16 在项目聊天同意', line(sha=HEAD[:7]), line('微信'), line('SkyDive'),
                     line(when='12-18 15:20'), f'合并许可：2026-12-18 15:20 UTC 在飞书同意，版本 {HEAD}',
                     f'合并许可：2026-12-18 15:20 UTC 在飞书同意，见 other-repo#3，版本 {HEAD}', '合并许可：第一档自动合并（merge-gate）',
                     '> ' + line()]:
            with self.subTest(text=text):
                self.assertEqual(gate.consent_lines(text), [])
                self.assertFalse(gate.tier3_consent(HEAD, text, None, None, self.caught_up)[0])
        self.assertIn('不是对某一版的同意记录', gate.tier3_consent(HEAD, line(sha=HEAD[:7]), None, None, self.never)[1])

    def test_line_at_current_head_passes(self):
        self.assertEqual(gate.tier3_consent(HEAD, line(), None, None, self.never), (True, None, False))

    def test_older_line_passes_only_when_head_caught_up_with_main(self):
        self.assertTrue(gate.tier3_consent(HEAD, line(sha=OLD), None, None, self.caught_up)[0])
        ok, why, _ = gate.tier3_consent(HEAD, line(sha=OLD), None, None, self.never)
        self.assertFalse(ok)
        self.assertIn('重新同意', why)

    def test_owner_label_names_the_head_it_was_added_on(self):
        self.assertEqual(self.label(event('labeled', 'tier-3-owner-ok', at='2026-12-18T11:30:00Z')), (HEAD, None, False))
        # Added before the latest push: consent is for the earlier head (the relay run and PR #81 do not count).
        self.assertEqual(self.label(event('labeled', 'tier-3-owner-ok', at='2026-12-18T10:00:00Z'))[0], OLD)
        self.assertIsNone(self.label(event('labeled', 'tier-3-owner-ok', at='2026-12-18T07:00:00Z'))[0])
        self.assertEqual(self.label(labels=()), (None, None, False))

    def test_label_close_to_a_push_is_neither_consent_nor_taken_off(self):
        # Added 2 minutes before the run of the push that made HEAD: the push may have come first.
        sha, why, bad = self.label(event('labeled', 'tier-3-owner-ok', at='2026-12-18T10:58:00Z'))
        self.assertEqual((sha, bad), (None, False))
        self.assertIn('摘掉再加一次', why)
        ok, why, stale = gate.tier3_consent(HEAD, '', sha, why, self.never)
        self.assertEqual((ok, stale), (False, False))
        self.assertIn('摘掉再加一次', why)
        # Long before that push: consent to the earlier head, taken off since content changed.
        self.assertEqual(self.label(event('labeled', 'tier-3-owner-ok', at='2026-12-18T10:50:00Z'))[0], OLD)
        self.assertEqual(self.label(event('labeled', 'tier-3-owner-ok', at='2026-12-18T11:00:01Z'))[0], HEAD)

    def test_label_through_an_app_or_by_others_does_not_count(self):
        for item in [event('labeled', 'tier-3-owner-ok', app='claude'), event('labeled', 'tier-3-owner-ok', login='someone'),
                     event('labeled', 'tier-3-owner-ok', login=GATE_BOT, user_type='Bot')]:
            with self.subTest(item=item):
                sha, _, bad = self.label(item)
                self.assertEqual((sha, bad), (None, True))
        owner_then_app = [event('labeled', 'tier-3-owner-ok'), event('unlabeled', 'tier-3-owner-ok', app='claude'),
                          event('labeled', 'tier-3-owner-ok', app='claude', at='2026-12-18T11:00:00Z')]
        self.assertTrue(self.label(*owner_then_app)[2])

    def test_label_consent_follows_content(self):
        self.assertEqual(gate.tier3_consent(HEAD, '', HEAD, None, self.never), (True, None, False))
        self.assertTrue(gate.tier3_consent(HEAD, '', OLD, None, self.caught_up)[0])
        self.assertEqual(gate.tier3_consent(HEAD, '', OLD, None, self.never)[2], True)   # content changed: label comes off
        self.assertEqual(gate.tier3_consent(HEAD, line(), OLD, None, self.never), (True, None, False))

    def test_verdicts(self):
        three = {'tier': 3, 'category': '重构', 'reasons': ['改了门禁自己的判定文件：.github/scripts/merge_gate.py'],
                 'blocking': False, 'gate_self': True}
        state, description = gate.verdict(three, ['owner-approved'], '合并许可：负责人同意', True, None)
        self.assertEqual(state, 'pending')
        self.assertIn('第三档', description)
        self.assertEqual(gate.verdict(three, [], '', True, None, owner_ok=True)[0], 'success')
        self.assertIn('不自动合并', gate.verdict(three, [], '', True, None, owner_ok=True)[1])
        self.assertEqual(gate.verdict(three, [], '', False, '等 Codex 审查', owner_ok=True)[0], 'pending')
        self.assertEqual(gate.verdict(dict(three, blocking=True), [], '', True, None)[0], 'failure')

    def test_tier_three_never_auto_merges(self):
        for state in ['success', 'pending']:
            for gate_required in [True, False]:
                self.assertFalse(gate.keep_auto_merge(state, 3, True, gate_required))


class MainOrderTests(unittest.TestCase):
    """main() must turn auto-merge off before it publishes success for a PR that changes the gate itself."""
    HEAD = 'f' * 40

    def run_main(self, disable_works, consent_at='2026-12-18T10:00:00Z', labels=('tier-3-owner-ok',), body='合并许可：负责人同意'):
        calls, pr = [], {'state': 'open', 'title': 'fix: relay', 'labels': [{'name': name} for name in labels],
                         'body': body, 'head': {'sha': self.HEAD, 'ref': 'claude-x'}, 'base': {'ref': 'main'},
                         'node_id': 'PR_x', 'auto_merge': {'merge_method': 'squash'}, 'draft': False}

        def fake_run(*args, check=True):
            calls.append(args)
            ok = disable_works or 'graphql' not in args
            if ok and 'graphql' in args:
                pr['auto_merge'] = None
            return subprocess.CompletedProcess(args, 0 if ok else 1, '', '')

        def fake_json(path):
            if '/contents/' in path:
                raise subprocess.CalledProcessError(1, ['gh'])
            if '/actions/workflows/ci.yml/runs?' in path:
                return {'workflow_runs': [
                    {'path': '.github/workflows/ci.yml', 'created_at': '2026-12-18T07:00:00Z', 'head_sha': 'e' * 40,
                     'pull_requests': [{'number': 78}]},
                    {'path': '.github/workflows/ci.yml', 'created_at': '2026-12-18T09:00:00Z', 'head_sha': self.HEAD,
                     'pull_requests': [{'number': 78}]}]}
            if path.endswith('/branches/main'):
                return {'protection': {'required_status_checks': {'contexts': ['quality', 'staging-deploy', 'merge-gate']}}}
            return dict(pr)

        def fake_pages(path, limit=30):
            if path.endswith('/files'):
                return [code('.github/workflows/merge-gate-relay.yml', 'x'), TEST]
            if path.endswith('/timeline'):
                return [event('labeled', 'tier-3-owner-ok', at=consent_at)]
            return [summary(self.HEAD)]

        argv = ['merge_gate.py', '--repo', 'o/r', '--pr', '78']
        with mock.patch.object(gate, 'run', fake_run), mock.patch.object(gate, 'gh_json', fake_json), \
                mock.patch.object(gate, 'gh_pages', fake_pages), mock.patch.object(sys, 'argv', argv), \
                contextlib.redirect_stdout(io.StringIO()):
            gate.main()
        self.calls = calls
        disable = [i for i, c in enumerate(calls) if 'graphql' in c]
        statuses = [(i, next(a for a in c if a.startswith('state='))) for i, c in enumerate(calls) if any('/statuses/' in a for a in c)]
        return disable, statuses

    def test_turns_auto_merge_off_before_success(self):
        disable, statuses = self.run_main(disable_works=True)
        self.assertEqual(len(disable), 1)
        self.assertEqual([state for _, state in statuses], ['state=success'])
        self.assertLess(disable[0], statuses[0][0])

    def test_withholds_success_when_auto_merge_stays_on(self):
        disable, statuses = self.run_main(disable_works=False)
        self.assertLess(disable[0], statuses[0][0])
        self.assertEqual([state for _, state in statuses], ['state=pending'])

    def test_consent_line_at_head_passes_but_never_auto_merges(self):
        body = f'合并许可：2026-12-18 15:20 UTC 在飞书同意，见 finsim-feedback#12，版本 {self.HEAD}'
        disable, statuses = self.run_main(disable_works=True, labels=(), body=body)
        self.assertEqual([state for _, state in statuses], ['state=success'])
        self.assertLess(disable[0], statuses[0][0])
        _, statuses = self.run_main(disable_works=True, labels=(), body=body.replace(self.HEAD, 'e' * 40))
        self.assertEqual([state for _, state in statuses], ['state=pending'])

    def test_consent_for_changed_content_is_taken_off(self):
        # Added while the head was eeee…; head has new content since (the fake git sees no catch-up with main).
        _, statuses = self.run_main(disable_works=True, consent_at='2026-12-18T08:00:00Z')
        self.assertEqual([state for _, state in statuses], ['state=pending'])
        self.assertTrue(any('DELETE' in c and any(a.endswith('/labels/tier-3-owner-ok') for a in c) for c in self.calls))
        self.assertTrue(any(a == 'labels[]=tier-3' for c in self.calls for a in c))


GRADING_FIX = code('lib/services/grading.service.ts', 'const max = Math.min(score, cap);', removed=['const max = score;'])
OWNER_USER = {'login': 'AlexAnys', 'type': 'User'}


def clearance(sha, who='Codex', why='只修了满分上限的边界，没改合并规则、线上成绩口径或公布方式', user=BOT, says='不属于第三档'):
    return {'user': user, 'body': f'审查结论\n独立审查：{who}，版本 {sha}，{says}，理由：{why}\n'}


def clears(comments, head, same_change):
    """Who cleared this version, or None."""
    who, says = gate.review_statement(comments, head, same_change)
    return who if says == gate.CLEARED else None


class ReviewedFixTests(unittest.TestCase):
    """Owner 2026-12-19: fixes, tightening and statistics that touch grading or permissions need only an independent
    review plus tests; the reviewer states for that version why it is neither tier-3 class."""

    def test_grading_and_permission_fixes_with_tests_can_be_cleared(self):
        cases = [
            ('fix(grading): 满分上限', [GRADING_FIX, TEST]),
            ('refactor(scores): 拆函数', [code('lib/metrics/scores.ts', 'x'), TEST]),
            ('fix(access): 学生只看到自己组', [code('lib/services/course-access.ts', 'x'), TEST]),
            ('fix(api): 收紧接口', [code('app/api/tasks/route.ts', 'const r = await requireRole(["teacher"]);'), TEST]),
            ('test: 补评分测试', [code('lib/services/grading.service.ts', 'x'), TEST]),
            ('feat(usage): 评审汇总补批改失败数', [code('lib/metrics/usage-summary.ts', 'x'), TEST]),
        ]
        for title, files in cases:
            with self.subTest(title=title):
                result = gate.classify(title, [], files, registry_text=REGISTRY)
                self.assertEqual(result['tier'], 2)
                self.assertTrue(result['reviewable'], result['reasons'])
        self.assertEqual(gate.classify(*cases[-1][:1], [], cases[-1][1], registry_text=REGISTRY)['category'], '统计汇总')

    def test_everything_else_still_waits_for_the_owner(self):
        cases = {
            '没带测试': ('fix(grading): 满分上限', [GRADING_FIX], ()),
            '账号安全': ('fix(auth): 登录', [code('lib/auth/session.ts', 'x'), TEST], ()),
            '密码文件': ('fix: 改密码', [code('lib/services/password-reset.ts', 'x'), TEST], ()),
            '删改数据': ('fix(grading): 清旧分', [code('lib/services/grading.service.ts', 'await prisma.score.deleteMany({})'), TEST], ()),
            '数据库': ('fix(grading): 加列', [GRADING_FIX, code('prisma/schema.prisma', 'x'), TEST], ()),
            '花钱': ('fix(grading): 重批', [code('lib/services/grading.service.ts', 'await aiGenerateJSON(x)'), TEST], ()),
            '门禁': ('fix(grading): 规则', [GRADING_FIX, code('AGENTS.md', 'x'), TEST], ()),
            '普通新功能': ('feat(grades): 新抽屉', [code('components/grades/evaluation-panel.tsx', 'x'), TEST], ()),
            '界面打磨': ('style(grades): 间距', [code('components/grades/evaluation-panel.tsx', 'x'), TEST], ()),
            '老师反馈': ('fix(grading): 满分上限', [GRADING_FIX, TEST], ('teacher-feedback',)),
            '要负责人看': ('fix(grading): 满分上限', [GRADING_FIX, TEST], ('needs-owner',)),
            '测试变少': ('fix(grading): 满分上限', [GRADING_FIX, code('tests/a.test.ts', removed=['it("a", () => {});'])], ()),
            '门禁自身': ('fix(grading): 门禁', [GRADING_FIX, code('.github/scripts/merge_gate.py', 'x'), TEST], ()),
        }
        for name, (title, files, labels) in cases.items():
            with self.subTest(name=name):
                self.assertFalse(gate.classify(title, list(labels), files, registry_text=REGISTRY)['reviewable'])
        self.assertFalse(gate.classify('fix: 文案', [], [code('components/a.tsx', 'x'), TEST])['reviewable'])   # already tier 1

    def test_clearance_names_this_version_and_comes_from_codex_or_the_owners_account(self):
        never = lambda reviewed, head: False
        self.assertEqual(clears([clearance(HEAD)], HEAD, never), 'Codex')
        self.assertEqual(clears([clearance(HEAD, who='另一个 Claude（评审线程）', user=OWNER_USER)], HEAD, never),
                         '另一个 Claude（评审线程）')
        self.assertIsNone(clears([clearance(HEAD, user={'login': 'someone', 'type': 'User'})], HEAD, never))
        self.assertIsNone(clears([clearance(HEAD, user={'login': 'AlexAnys', 'type': 'Bot'})], HEAD, never))
        self.assertIsNone(clears([clearance(OLD)], HEAD, never))
        self.assertEqual(clears([clearance(OLD)], HEAD, lambda reviewed, head: reviewed == OLD), 'Codex')
        self.assertIsNone(clears([clearance(HEAD, why='没问题')], HEAD, never))   # a real reason, not a nod
        bare = {'user': BOT, 'body': f'独立审查：Codex，版本 {HEAD}，理由：只修了满分上限的边界情况'}
        self.assertIsNone(clears([bare], HEAD, never))
        self.assertIsNone(clears([], HEAD, never))

    def test_verdicts(self):
        result = gate.classify('fix(grading): 满分上限', [], [GRADING_FIX, TEST])
        state, description = gate.verdict(result, [], '', True, None)
        self.assertEqual(state, 'pending')
        self.assertIn('独立审查者写明不属第三档', description)
        cleared = gate.clear_for_tier1(result, 'Codex')
        self.assertEqual(cleared['tier'], 1)
        self.assertEqual(gate.verdict(cleared, [], '', True, None),
                         ('success', '第一档（带测试的问题修复，Codex 写明不属第三档），Codex 已审到这一版'))
        self.assertEqual(gate.verdict(cleared, [], '', False, '等 Codex 审到这一版')[0], 'pending')
        self.assertTrue(gate.keep_auto_merge('success', 1, False, False))

    def test_labels_still_raise_a_cleared_pr(self):
        cleared = gate.clear_for_tier1(gate.classify('fix(grading): 满分上限', [], [GRADING_FIX, TEST]), 'Codex')
        raised = gate.apply_tier_labels(cleared, ['tier-3'], [event('labeled', 'tier-3', login='AlexAnys')])
        self.assertEqual(raised['tier'], 3)
        raised = gate.apply_tier_labels(cleared, [], [event('labeled', 'needs-owner', login='AlexAnys')])
        self.assertEqual(raised['tier'], 2)

    def test_main_clears_with_a_statement_on_this_version(self):
        statuses = []

        def fake_run(*args, check=True):
            if any('/statuses/' in a for a in args):
                statuses.append(next(a for a in args if a.startswith(('state=', 'description='))
                                     and a.startswith('description=')))
            return subprocess.CompletedProcess(args, 0, '', '')

        def fake_json(path):
            if '/contents/' in path:
                raise subprocess.CalledProcessError(1, ['gh'])
            if path.endswith('/branches/main'):
                return {'protection': {}}
            return {'state': 'open', 'title': 'fix(grading): 满分上限', 'labels': [], 'body': '', 'head': {'sha': HEAD, 'ref': 'x'},
                    'base': {'ref': 'main'}, 'node_id': 'PR_x', 'auto_merge': None, 'draft': False}

        def pages(comments):
            def fake_pages(path, limit=30):
                if path.endswith('/files'):
                    return [GRADING_FIX, TEST]
                if path.endswith('/timeline'):
                    return []
                return [summary(HEAD)] + comments
            return fake_pages

        for comments, expected in [([clearance(HEAD)], '第一档'), ([], '第二档'), ([clearance(OLD)], '第二档')]:
            with self.subTest(expected=expected, n=len(comments)), mock.patch.object(gate, 'run', fake_run), \
                    mock.patch.object(gate, 'gh_json', fake_json), mock.patch.object(gate, 'gh_pages', pages(comments)), \
                    mock.patch.object(gate, 'caught_up_with_main', lambda reviewed, head: False), \
                    mock.patch.object(sys, 'argv', ['merge_gate.py', '--repo', 'o/r', '--pr', '90']), \
                    contextlib.redirect_stdout(io.StringIO()):
                gate.main()
                self.assertTrue(statuses[-1].startswith('description=' + expected), statuses[-1])

    def test_a_copied_template_is_not_a_statement(self):
        same = lambda *_: False
        for who, why in [('<审查者>', '只修了边界，没改合并规则'), ('Codex', '<为什么不改合并规则、不改线上成绩口径或公布方式>')]:
            self.assertIsNone(clears([clearance(HEAD, who=who, why=why)], HEAD, same))
        self.assertEqual(clears([clearance(HEAD)], HEAD, same), 'Codex')

    def test_rules_describe_the_clearance(self):
        agents = (ROOT / 'AGENTS.md').read_text()
        self.assertIn('独立审查：', agents)
        self.assertIn('不属于第三档', agents)


def tested_fix(name, *added, removed=()):
    return tier('fix: x', [code(name, *(added or ('const x = 1;',)), removed=removed), TEST])


def server_code():
    """(path, text without whole-line comments) of the app's server code."""
    for folder in ('app/api', 'lib'):
        for path in sorted((ROOT / folder).rglob('*.ts')) + sorted((ROOT / folder).rglob('*.tsx')):
            name = path.relative_to(ROOT).as_posix()
            if not name.startswith('lib/types/'):
                yield name, re.sub(r'^\s*(//|/?\*).*$', '', path.read_text(), flags=re.M)


def functions(text, exported=''):
    """(name, parameters) of functions, declared or assigned."""
    declared = re.findall(rf'^\s*{exported}(?:async )?function (\w+)(?:<[^>]*>)?\(([^)]*)', text, re.M)
    return declared + re.findall(rf'^\s*{exported}const (\w+)\s*=\s*(?:async\s*)?\(([^)]*)', text, re.M)


class GradeCoverageTests(unittest.TestCase):
    """Reads the real app code, so that a route, service or permission helper the gate does not know fails here instead of
    being merged on its own. To fix a failure, put the route in a folder the gate already watches or give the helper a
    name it knows (assertX, teacherXScope, …); only when neither fits, extend the lists in merge_gate.py (tier 3). It
    cannot see everything: a changed number or condition on a line without any of these words is left to the reviewer."""

    # Server files that mention grades or criteria without deciding a grade, when it is published or who sees it.
    ONLY_MENTIONS = {
        'lib/services/notification.service.ts': '成绩公布后发站内提醒，不带分数',
        'lib/services/usage-report.service.ts': '给管理员数有几份公布了、几份要复核',
        'lib/services/course.service.ts': '彻底删除课程时一并删提交；删数据另有规则',
        'lib/services/roster.service.ts': '名单里只显示交了几份',
        'lib/services/feature-health.service.ts': '数批改有没有连着失败，好开问题单（PR 101 加进来）',
        'app/api/ai/task-draft/from-context/route.ts': 'AI 起草，老师改过、发布时才成为题目',
        'app/api/ai/task-draft/quiz/route.ts': 'AI 起草，老师改过、发布时才成为题目',
        'app/api/ai/task-draft/subjective/route.ts': 'AI 起草，老师改过、发布时才成为题目',
    }
    # Imported by the grading services, without a say in the result.
    PLUMBING = {'lib/db/prisma.ts', 'lib/pagination.ts', 'lib/utils.ts', 'lib/services/audit.service.ts',
                'lib/services/usage.service.ts', 'lib/services/notification.service.ts', 'lib/services/storage.service.ts'}
    # In lib/auth but not a permission check: named after what they do, or listed here.
    OTHER_VERBS = ('load', 'resolve', 'record', 'build', 'format', 'parse', 'log')
    NOT_A_PERMISSION_CHECK = {'isStudentSelfRegistrationEnabled': '注册开关，只在登录目录里用'}

    def assertWatched(self, result, reviewable=True):
        self.assertEqual((result['tier'], result['reviewable']), (2, reviewable), result['reasons'])

    def test_known_routes_and_services(self):
        paths = [f'app/api/{route}/route.ts' for route in (
            'submissions', 'submissions/batch', 'submissions/batch-release', 'submissions/[id]', 'submissions/[id]/grade',
            'submissions/[id]/ungrade', 'submissions/[id]/retry-grade', 'submissions/[id]/release', 'submissions/[id]/restore',
            'async-jobs/[id]/retry', 'tasks/[id]', 'ai/chat', 'lms/task-instances/[id]/release-config', 'lms/task-instances/[id]/snapshot',
            'lms/quiz-questions/[id]/check', 'lms/dashboard/summary', 'lms/tasks/[id]/adaptive-quiz/next')]
        paths += [f'lib/{name}.ts' for name in (
            'validators/submission.schema', 'validators/task.schema', 'learning/review', 'utils/student-task-view', 'utils/task-points',
            'utils/quiz-question-payload', 'services/task.service', 'services/task-instance.service', 'services/task-version',
            'services/async-job.service', 'services/question-bank.service', 'services/import-job.service', 'services/dashboard.service',
            'services/document-ingestion.service', 'services/analytics-v2.service', 'services/insights.service',
            'services/scope-insights.service', 'services/weekly-insight.service', 'services/instance-objective-stats.service',
            'services/feature-flag.service')]
        for path in paths:
            with self.subTest(path=path):
                self.assertTrue((ROOT / path).is_file())
                self.assertWatched(tested_fix(path))
        for path in ['app/api/lms/courses/[id]/release-all/route.ts', 'app/api/exams/[id]/grade/route.ts', 'lib/grading/late.ts']:
            with self.subTest(new=path):
                self.assertWatched(tested_fix(path))

    def test_who_may_register_waits_for_the_owner(self):
        self.assertIn('role: z.enum(', (ROOT / 'lib/validators/auth.schema.ts').read_text())
        for path in ['lib/validators/auth.schema.ts', 'proxy.ts']:
            with self.subTest(path=path):
                self.assertWatched(tested_fix(path), reviewable=False)

    def test_lines_that_decide_grades_or_visibility(self):
        """One sample for each word the line rows know, added or removed in a file that is otherwise ordinary."""
        lines = ['await assertSubmissionReadable(id, user);', 'if (!isAuthorizedForInstance(instance, user)) return;',
                 'if (!isStudentInInstanceGroups(ids, id)) return;', 'const session = await getSession();',
                 'const role = await getCourseActorRole(id, user);', 'return success(studentTaskView(task));',
                 'return success(stripSubmissionForStudent(row));', 'const scope = teacherCourseScope(id);',
                 'const mine = studentInstanceFilter(id, classId);', 'const classes = managedClassWhere(user);',
                 'const scope = courseClassFilter(id);', 'const rows = unreleasedWhere(id);', 'throw new Error("FORBIDDEN");',
                 'if (user.role === "student") return;', 'const student = viewer?.role === "student";', 'filters.classId = user.classId;',
                 'filters.teacherId = user.id;', 'filters.createdBy = user.id;', 'filters.studentId = user.id;', 'filters.userId = user.id;',
                 'filters.status = "published";', 'return { teachers: { some: { teacherId } } };', 'return { classes: { some: { classId } } };',
                 'name: post.anonymous ? "匿名学生" : post.name,', 'data: { releasedAt: new Date() },', 'releaseSuppressedAt: null,',
                 'autoReleaseAt: null,', 'releaseMode: "auto",', 'reviewReason: null,', 'submissions: { select: { score: true } },']
        lines += [f'if (row.{owner} !== me) return;' for owner in ('createdBy', 'creatorId', 'ownerId', 'teacherId', 'studentId')]
        lines += [f'where: {{ id, {owner}: me }},' for owner in ('createdBy', 'creatorId', 'ownerId', 'teacherId', 'studentId', 'classId', 'userId')]
        lines += [f'await tx.{model}.update({{ data }});' for model in (
            'submission', 'simulationSubmission', 'quizSubmission', 'subjectiveSubmission', 'quizAttempt')]
        lines += [f'await prisma.submission.{call}({{}});' for call in (
            'findMany', 'findUnique', 'count', 'aggregate', 'groupBy', 'create', 'updateManyAndReturn', 'upsert')]
        for line in lines:
            with self.subTest(line=line):
                self.assertWatched(tested_fix('lib/services/ordinary.service.ts', line))
                self.assertWatched(tested_fix('lib/services/ordinary.service.ts', removed=[line]))

    def test_new_server_files_about_grades_are_watched(self):
        fields = re.compile(next(pattern for pattern, reason, _ in gate.RED_LINES if reason == gate.GRADE_SURFACE)
                            + r'|\b(scoringCriteria|correctOptionIds|maxPoints|strictnessLevel)\b')
        found = {name for name, text in server_code() if fields.search(text)}
        self.assertGreater(len(found), 40)
        for name in sorted(found - set(self.ONLY_MENTIONS)):
            with self.subTest(path=name):
                self.assertGreaterEqual(tested_fix(name)['tier'], 2)
        stale = {name for name in self.ONLY_MENTIONS if name not in found and (ROOT / name).exists()}
        self.assertEqual(stale, set(), '不再提到成绩的文件从名单里删掉')

    def test_what_the_grading_services_import_is_watched(self):
        seen = 0
        for service in ('grading', 'release', 'submission', 'quiz-attempt'):
            source = ROOT / f'lib/services/{service}.service.ts'
            for target in re.findall(r'^import (?!type\b)[^;]*?from "((?:@/|\.\.?/)[^"]+)"', source.read_text(), re.M):
                base = ROOT / target[2:] if target.startswith('@/') else (source.parent / target).resolve()
                path = next((p for p in (base, Path(f'{base}.ts'), Path(f'{base}.tsx'), base / 'index.ts') if p.is_file()), None)
                with self.subTest(service=service, imports=target):
                    self.assertIsNotNone(path)
                    name, seen = path.relative_to(ROOT).as_posix(), seen + 1
                    if name not in self.PLUMBING and not name.startswith('lib/types/'):
                        self.assertGreaterEqual(tested_fix(name)['tier'], 2)
        self.assertGreater(seen, 25)

    def test_every_permission_helper_is_recognised_at_its_callers(self):
        helpers = set()
        for path in sorted((ROOT / 'lib/auth').rglob('*.ts')):
            helpers |= {name for name, _ in functions(path.read_text(), 'export ') if not name.startswith(self.OTHER_VERBS)}
        for _, text in server_code():
            for name, params in functions(text, '(?:export )?'):
                person = re.search(r'\b(user|userId|teacherId|studentId|classId)\b', params)
                if re.match('assert[A-Z]', name) or (person and re.search('(Scope|Filter|Where)$', name)):
                    helpers.add(name)
        self.assertGreater(len(helpers), 30)
        for helper in sorted(helpers - set(self.NOT_A_PERMISSION_CHECK)):
            with self.subTest(helper=helper):
                removed = tested_fix('lib/services/ordinary.service.ts', removed=[f'    await {helper}(id, user);'])
                self.assertEqual(removed['tier'], 2)

    def test_screens_and_ordinary_work_stay_tier_one(self):
        shown = ['<Card releaseMode={releaseMode} className="p-4" />', '{row.reviewReason && <Badge>要复核</Badge>}',
                 'if (code === "FORBIDDEN") return "没有权限";']
        for path in ['components/instance-detail/progress-board.tsx', 'components/grades/feedback-drawer.tsx', 'app/(student)/grades/page.tsx',
                     'app/teacher/instances/[id]/page.tsx']:
            with self.subTest(path=path):
                self.assertTrue((ROOT / path).is_file())
                self.assertEqual(tier('style: 间距', [code(path, *shown)])['tier'], 1)
        for path in ['app/api/lms/announcements/route.ts', 'app/api/notifications/route.ts', 'lib/services/announcement.service.ts',
                     'lib/services/schedule.service.ts', 'lib/utils/transcript-stats.ts']:
            with self.subTest(path=path):
                self.assertTrue((ROOT / path).is_file())
                self.assertEqual(tested_fix(path)['tier'], 1)
        self.assertEqual(tier('docs: x', [code('agent_docs/teaching-mode.md', 'releaseMode，没权限返回 FORBIDDEN')])['tier'], 1)

    def test_only_layouts_check_entry_among_the_screens(self):
        checks = re.compile(r'^import (?!type\b)[^;]*?from "@/lib/(auth/(?!client-session)[^"]*|db/prisma)"', re.M)
        screens = [path for folder in ('app', 'components') for path in (ROOT / folder).rglob('*.tsx')]
        entry = {path for path in screens if checks.search(path.read_text())}
        self.assertGreater(len(entry), 2)
        for path in sorted(entry):
            name = path.relative_to(ROOT).as_posix()
            with self.subTest(path=name):
                self.assertEqual(tested_fix(name, removed=['  if (session?.user.role !== "teacher") redirect("/");'])['tier'], 2)

    def test_the_new_rows_only_raise(self):
        service = code('lib/services/dashboard.service.ts', 'const x = 1;')
        # Tier 1 before these rows: now a review is enough, whatever the kind of change.
        for title in ['Revert "fix(dashboard): x"', 'perf: x', 'style: x']:
            with self.subTest(title=title):
                self.assertWatched(tier(title, [service]))
        self.assertWatched(tier('feat(board): x', [code(gate.REGISTRY, '  key: "board",'), service]))
        # Already waiting for the owner before these rows: a review still cannot clear it.
        self.assertWatched(tier('feat(stats): x', [service, TEST]), reviewable=False)
        self.assertWatched(tier('fix: 没带测试', [service]), reviewable=False)
        deletes = tested_fix('app/api/submissions/batch/route.ts', 'await prisma.submission.deleteMany({ where });')
        self.assertWatched(deletes, reviewable=False)


class SecondReaderTests(unittest.TestCase):
    """An agent that did not write the change has read it (owner, 2026-12-22), whatever the tier below 3."""

    def test_only_words_and_tests_go_without_one(self):
        needs = gate.needs_second_reader
        for name in ['components/simulation/simulation-runner.tsx', 'app/layout.tsx', 'instrumentation.ts', 'lib/services/storage.service.ts',
                     'public/x.svg', 'scripts/ops/backup.sh', '.gitignore', '.github/scripts/change_policy.py', 'playwright.config.ts',
                     'AGENTS.md', 'CLAUDE.md', '.github/AGENTS.md', '.claude/skills/verify/SKILL.md', 'docs/AGENTS.md', '.harness/lessons.md',
                     'tests/CLAUDE.md', 'agent_docs/deployment.md', 'agent_docs/validation-routing.md']:
            with self.subTest(path=name):
                self.assertTrue(needs([code(name, 'x'), TEST]))
        self.assertFalse(needs([TEST, code('lib/a.test.ts', 'x'), code('README.md', 'x'), code('agent_docs/a.md', 'x')]))
        self.assertTrue(needs([{'filename': 'tests/a.ts', 'previous_filename': 'lib/a.ts', 'status': 'renamed'}]))

    def judge(self, comments, base='main', labels=(), body='', title='fix(ui): 间距', timeline=()):
        """main() on an ordinary tier-1 fix: (last status, printed text)."""
        seen, printed = [], io.StringIO()

        def fake_run(*args, check=True):
            seen.append(args)
            return subprocess.CompletedProcess(args, 0, '', '')

        def fake_json(path):
            if '/contents/' in path:
                raise subprocess.CalledProcessError(1, ['gh'])
            if '/branches/' in path:
                return {'protection': {'required_status_checks': {'contexts': ['quality', 'staging-deploy']}}}
            return {'state': 'open', 'title': title, 'labels': [{'name': name} for name in labels], 'body': body,
                    'head': {'sha': HEAD, 'ref': 'x'}, 'base': {'ref': base}, 'node_id': 'PR_x', 'auto_merge': None, 'draft': False}

        def fake_pages(path, limit=30):
            if path.endswith('/files'):
                return [code('components/quiz/timer.tsx', 'const x = 1;'), TEST]
            return list(timeline) if path.endswith('/timeline') else [summary(HEAD)] + comments

        with mock.patch.object(gate, 'run', fake_run), mock.patch.object(gate, 'gh_json', fake_json), \
                mock.patch.object(gate, 'gh_pages', fake_pages), mock.patch.object(gate, 'caught_up_with_main', lambda *_: False), \
                mock.patch.object(sys, 'argv', ['merge_gate.py', '--repo', 'o/r', '--pr', '90']), contextlib.redirect_stdout(printed):
            gate.main()
        states = [a for c in seen if any('/statuses/' in a for a in c) for a in c if a.startswith('state=')]
        return states[-1].removeprefix('state='), printed.getvalue()

    def test_an_ordinary_fix_waits_for_the_statement_and_stays_tier_one(self):
        state, text = self.judge([])
        self.assertEqual(state, 'pending')
        self.assertIn('第一档', text)
        self.assertEqual(self.judge([clearance(OLD)])[0], 'pending')
        self.assertEqual(self.judge([clearance(HEAD)])[0], 'success')
        self.assertEqual(self.judge([], title='Revert "fix(ui): 间距"')[0], 'pending')

    def test_a_reader_who_says_it_is_the_owners_to_decide_makes_it_so(self):
        his = dict(clearance(HEAD, who='另一个 Claude', user=OWNER_USER, says='要负责人同意', why='放宽了老师能看到的班级范围'),
                   created_at='2026-12-22T15:00:00Z', updated_at='2026-12-22T15:00:00Z')
        state, text = self.judge([clearance(HEAD), his])   # the later statement counts
        self.assertEqual(state, 'pending')
        self.assertIn('第二档', text)
        approved = dict(labels=['owner-approved'], body='合并许可：负责人 2026-12-22 15:44 UTC 在 Claude Duet 同意')
        label = lambda when: [{'event': 'labeled', 'label': {'name': 'owner-approved'}, 'actor': {'login': 'AlexAnys'}, 'created_at': when}]
        self.assertEqual(self.judge([his], **approved, timeline=label('2026-12-22T15:45:00Z'))[0], 'success')   # read, and then he agreed
        # He agreed first; the reader then found something he had not been told. His earlier yes does not cover that.
        state, text = self.judge([his], **approved, timeline=label('2026-12-22T14:00:00Z'))
        self.assertEqual(state, 'pending')
        self.assertIn('第二档，等负责人', text)
        # An older comment edited into an objection after someone else's clearance.
        newer = dict(clearance(HEAD), created_at='2026-12-22T14:30:00Z', updated_at='2026-12-22T14:30:00Z')
        self.assertEqual(self.judge([dict(his, created_at='2026-12-22T14:00:00Z'), newer])[0], 'pending')
        self.assertEqual(self.judge([], **approved, title='feat(ui): 新页面')[0], 'pending')   # he agreed, nobody read it

    def test_a_pr_against_another_branch_never_opens_main(self):
        self.assertEqual(self.judge([clearance(HEAD)], base='claude-stack')[0], 'pending')


class MissedEditTests(unittest.TestCase):
    """Edits that passed as tier 1 in the 2026-12-23 review although they decide accounts, data or the checks themselves."""

    def test_they_wait_for_the_owner(self):
        for name, line in [('lib/services/roster-import.service.ts', 'role: "teacher",'),
                           ('lib/services/profile.service.ts', 'data: { passwordHash: await hash(next, 4) },'),
                           ('playwright.pilot.config.ts', 'testMatch: "core-flows.spec.ts",'), ('postcss.config.mjs', 'export default {}'),
                           ('lib/services/profile.service.ts', '  .deleteMany({ where: {} });'), ('lib/services/profile.service.ts', '    .delete({'),
                           ('lib/services/profile.service.ts', '    .delete({ where: { id } });')]:
            with self.subTest(path=name, line=line):
                result = tier('fix: x', [code(name, line), TEST])
                self.assertEqual((result['tier'], result['reviewable']), (2, False))
        self.assertEqual(tested_fix('lib/services/profile.service.ts', "  params.delete('page');")['tier'], 1)

    def test_default_on_in_either_quote_style(self):
        registry = REGISTRY.replace('"', "'")
        self.assertNotIn('student_card', gate.off_by_default(REGISTRY) | gate.off_by_default(registry.replace("key: 'student_card'", 'key: "student_card"')))
        for line in ('    defaultRollout: "all",', "    defaultRollout: 'all',"):
            self.assertEqual(tier('fix: x', [code('lib/features/registry.ts', line), TEST])['tier'], 2)


class CaughtUpTests(unittest.TestCase):
    """A review still covers head only when head is exactly the reviewed commit merged with main."""

    def test_tree_identity_across_update_branch(self):
        old = os.getcwd()
        with tempfile.TemporaryDirectory() as tmp:
            os.chdir(tmp)
            try:
                git = lambda *a: subprocess.run(['git', *a], check=True, capture_output=True, text=True).stdout.strip()
                git('init', '-q', '-b', 'main')
                git('config', 'user.email', 't@t'); git('config', 'user.name', 't')
                block = ['def handler():', '    ready = check()', '    note()', '    flag = False', '    log(flag)', '    save()', '    return flag']
                body = ['# first'] + block + [f'# line {i}' for i in range(10)] + block + [f'# tail {i}' for i in range(20)]
                Path('f.py').write_text('\n'.join(body) + '\n')
                git('add', 'f.py'); git('commit', '-qm', 'base')
                lines = lambda: Path('f.py').read_text().split('\n')
                def set_flag(index, value):
                    content = lines(); content[index] = f'    flag = {value}'; Path('f.py').write_text('\n'.join(content))
                first, second = 4, 4 + len(block) + 10
                edit = lambda old_text, new_text: Path('f.py').write_text(Path('f.py').read_text().replace(old_text, new_text, 1))
                git('switch', '-qc', 'pr')
                set_flag(first, True); git('commit', '-qam', 'pr')
                reviewed = git('rev-parse', 'HEAD')
                git('switch', '-q', 'main'); edit('# tail 15', '# tail 15 main'); git('commit', '-qam', 'main moves')
                git('switch', '-q', 'pr'); git('merge', '-q', '--no-edit', 'main')
                git('update-ref', 'refs/remotes/origin/main', 'main')
                self.assertTrue(gate.caught_up_with_main(reviewed, git('rev-parse', 'HEAD')))
                # The same edit moved to the second copy: identical patch text and context, different behaviour.
                set_flag(first, False); set_flag(second, True); git('commit', '-qam', 'moved')
                self.assertFalse(gate.caught_up_with_main(reviewed, git('rev-parse', 'HEAD')))
                git('reset', '-q', '--hard', 'HEAD~1'); edit('# line 3', '# line 3 extra'); git('commit', '-qam', 'extra')
                self.assertFalse(gate.caught_up_with_main(reviewed, git('rev-parse', 'HEAD')))
            finally:
                os.chdir(old)


    def test_owner_consent_survives_catching_up_but_not_a_content_push(self):
        old = os.getcwd()
        with tempfile.TemporaryDirectory() as tmp:
            os.chdir(tmp)
            try:
                git = lambda *a: subprocess.run(['git', *a], check=True, capture_output=True, text=True).stdout.strip()
                git('init', '-q', '-b', 'main')
                git('config', 'user.email', 't@t'); git('config', 'user.name', 't')
                Path('gate.py').write_text('AUTO = False\n'); Path('app.ts').write_text('a\n')
                git('add', '.'); git('commit', '-qm', 'base')
                git('switch', '-qc', 'pr'); Path('gate.py').write_text('AUTO = False\nTIER3 = 1\n'); git('commit', '-qam', 'pr')
                consented = git('rev-parse', 'HEAD')
                body = f'合并许可：2026-12-18 15:20 UTC 在 Claude Duet 同意，版本 {consented}'
                git('switch', '-q', 'main'); Path('app.ts').write_text('b\n'); git('commit', '-qam', 'main moves')
                git('update-ref', 'refs/remotes/origin/main', 'main')
                git('switch', '-q', 'pr'); git('merge', '-q', '--no-edit', 'main')
                merged = git('rev-parse', 'HEAD')
                self.assertTrue(gate.tier3_consent(merged, body, None, None, gate.caught_up_with_main)[0])
                git('switch', '-qc', 'rebased', consented); git('rebase', '-q', 'main')
                self.assertTrue(gate.tier3_consent(git('rev-parse', 'HEAD'), body, None, None, gate.caught_up_with_main)[0])
                git('switch', '-q', 'pr'); Path('gate.py').write_text('AUTO = True\nTIER3 = 1\n'); git('commit', '-qam', 'loosen')
                ok, why, _ = gate.tier3_consent(git('rev-parse', 'HEAD'), body, None, None, gate.caught_up_with_main)
                self.assertFalse(ok)
                self.assertIn('重新同意', why)
            finally:
                os.chdir(old)


class ForkPrTests(unittest.TestCase):
    REPO = 'AlexAnys/finsim_Mini'

    def event(self, full_name='someone/finsim_Mini', owner='someone', branch='fix/a&b', sha='abc123'):
        return {'workflow_run': {'head_repository': {'full_name': full_name, 'owner': {'login': owner}},
                                 'head_branch': branch, 'head_sha': sha}}

    def pages(self, prs):
        asked = []
        def fake(path):
            asked.append(path)
            return prs
        return fake, asked

    def test_finds_the_open_pr_at_that_commit(self):
        fake, asked = self.pages([{'number': 90, 'head': {'sha': 'old'}}, {'number': 91, 'head': {'sha': 'abc123'}}])
        self.assertEqual(gate.fork_pr_number(self.event(), self.REPO, fake), 91)
        self.assertEqual(asked, ['repos/AlexAnys/finsim_Mini/pulls?state=open&head=someone%3Afix%2Fa%26b'])

    def test_nothing_when_pushed_again_or_closed(self):
        fake, _ = self.pages([{'number': 91, 'head': {'sha': 'newer'}}])
        self.assertIsNone(gate.fork_pr_number(self.event(), self.REPO, fake))
        fake, _ = self.pages([])
        self.assertIsNone(gate.fork_pr_number(self.event(), self.REPO, fake))

    def test_leaves_own_branches_and_deleted_forks_to_the_relay(self):
        fake, asked = self.pages([{'number': 91, 'head': {'sha': 'abc123'}}])
        self.assertIsNone(gate.fork_pr_number(self.event(full_name=self.REPO), self.REPO, fake))
        self.assertIsNone(gate.fork_pr_number({'workflow_run': {'head_repository': None, 'head_branch': 'x', 'head_sha': 'abc123'}}, self.REPO, fake))
        self.assertEqual(asked, [])


class WorkflowTests(unittest.TestCase):
    TEXT = (ROOT / '.github/workflows/merge-gate.yml').read_text()
    RELAY = (ROOT / '.github/workflows/merge-gate-relay.yml').read_text()

    def test_judges_only_with_mains_copy(self):
        # issue_comment and repository_dispatch run the default branch's workflow; pull_request would run the PR's,
        # and pull_request_target is blocked by default in public repositories since 2026-12-02.
        self.assertNotRegex(self.TEXT, r'(?m)^  pull_request(_target)?:')
        self.assertNotIn('refs/pull', self.TEXT)
        self.assertNotIn('head.sha', self.TEXT)
        self.assertIn('ref: main', self.TEXT)
        self.assertIn('persist-credentials: false', self.TEXT)
        self.assertIn('python3 .github/scripts/merge_gate.py', self.TEXT)

    def test_reacts_to_codex_and_dispatch(self):
        for needle in ['issue_comment:', 'repository_dispatch:', 'types: [merge-gate]']:
            self.assertIn(needle, self.TEXT)
        self.assertIn(gate.CODEX, self.TEXT)

    def test_owner_clearance_comments_trigger_a_new_verdict(self):
        # A clearance written from the owner's account (other Claude sessions write as him) must re-run the gate
        # when posted, and also when edited or deleted, so taking it back is not left to a later event.
        self.assertIn('types: [created, edited, deleted]', self.TEXT)
        condition = next(line for line in self.TEXT.splitlines() if f"user.login == '{gate.OWNER}'" in line)
        self.assertIn("github.event.issue.pull_request", condition)
        self.assertIn("github.event.comment.user.type == 'User'", self.TEXT)
        self.assertIn("contains(github.event.comment.body, '独立审查')", self.TEXT)
        self.assertIn("contains(github.event.changes.body.from, '独立审查')", self.TEXT)
        self.assertIn('独立审查', gate.REVIEW_LINE.pattern)

    def test_relay_only_forwards_pr_changes(self):
        self.assertRegex(self.RELAY, r'(?m)^  pull_request:')
        for kind in ['synchronize', 'labeled', 'unlabeled', 'edited', 'ready_for_review', 'auto_merge_enabled']:
            self.assertIn(kind, self.RELAY)
        self.assertNotIn('actions/checkout', self.RELAY)
        self.assertNotIn('python3', self.RELAY)
        self.assertIn('event_type=merge-gate', self.RELAY)
        # Own branches dispatch; a fork's token is read-only, so its PRs are picked up through workflow_run.
        self.assertIn('if: github.event.pull_request.head.repo.full_name == github.repository', self.RELAY)

    def test_fork_prs_come_back_through_workflow_run(self):
        self.assertRegex(self.RELAY, r'(?m)^name: Merge Gate Relay$')
        self.assertIn('workflow_run:\n    workflows: [Merge Gate Relay]\n    types: [completed]', self.TEXT)
        self.assertIn("github.event.workflow_run.head_repository.full_name != github.repository", self.TEXT)
        self.assertIn('--find-fork-pr "$GITHUB_EVENT_PATH"', self.TEXT)
        self.assertIn("needs.find-fork-pr.outputs.pr != ''", self.TEXT)

    def test_rules_name_the_labels_and_status(self):
        agents = (ROOT / 'AGENTS.md').read_text()
        for name in [gate.CONTEXT, gate.OWNER_APPROVED, gate.OWNER_TIER3, gate.NEEDS_OWNER, gate.TEACHER_FEEDBACK,
                     *gate.TIER_LABELS.values()]:
            with self.subTest(name=name):
                self.assertIn(name, agents)


if __name__ == '__main__':
    unittest.main()

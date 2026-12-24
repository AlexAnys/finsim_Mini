"""merge-gate says whether a PR has all it needs before it merges."""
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


def judge(title, files):
    return gate.classify(title, files)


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
    def test_bug_fix_with_test_needs_nobody(self):
        result = judge('fix(quiz): 修复计时', [code('components/quiz/timer.tsx', 'const x = 1;'), TEST])
        self.assertEqual((result['needs'], result['category']), (0, '带测试的问题修复'))

    def test_bug_fix_without_test_waits(self):
        result = judge('fix(quiz): 修复计时', [code('components/quiz/timer.tsx', 'const x = 1;')])
        self.assertEqual(result['needs'], gate.PRODUCT)
        self.assertIn('问题修复没有带测试', result['reasons'])

    def test_red_paths(self):
        for name in ['.github/workflows/ci.yml', 'AGENTS.md', 'lib/auth/guards.ts', 'prisma/schema.prisma',
                     'lib/services/grading.service.ts', 'lib/metrics/scores.ts', 'lib/ai/prompts/x.md',
                     'lib/services/ai.service.ts', 'package.json', 'scripts/ops/deploy-release.sh', 'Dockerfile',
                     'app/(auth)/login/page.tsx', 'lib/student-card/rows.ts', 'app/api/cron/route.ts',
                     'components/grades/score-badge.tsx', 'lib/services/submission.service.ts', 'tests/e2e/infra/page-sweep.ts']:
            with self.subTest(path=name):
                self.assertEqual(judge('refactor: x', [code(name, 'x')])['needs'], gate.PRODUCT)

    def test_access_named_tests_are_not_red(self):
        files = [code('components/course/list.tsx', 'x'), code('tests/assert-course-access.test.ts', 'it("a", () => {});')]
        self.assertEqual(judge('fix: x', files)['needs'], 0)

    def test_renamed_from_a_red_path_waits(self):
        entry = code('lib/helpers/guards.ts', 'x')
        entry['previous_filename'] = 'lib/auth/guards.ts'
        self.assertEqual(judge('refactor: x', [entry])['needs'], gate.PRODUCT)

    def test_red_lines_in_ordinary_files(self):
        for line in ['const r = await requireRole(["teacher"]);', 'await prisma.task.deleteMany({ where });',
                     'await tx.submission.updateMany({})', 'await aiGenerateText({ feature })', 'await prisma.$executeRaw`x`']:
            with self.subTest(line=line):
                self.assertEqual(judge('refactor: x', [code('app/api/tasks/route.ts', line)])['needs'], gate.PRODUCT)
        removed_guard = code('app/api/tasks/route.ts', 'x', removed=['await requireAuth();'])
        self.assertEqual(judge('refactor: x', [removed_guard])['needs'], gate.PRODUCT)

    def test_red_lines_inside_tests_are_fine(self):
        files = [code('components/x.tsx', 'x'), code('tests/x.test.ts', 'await prisma.task.deleteMany();', 'it("a", () => {});')]
        self.assertEqual(judge('fix: x', files)['needs'], 0)

    def test_weakened_tests_block(self):
        cases = [
            {'filename': 'tests/old.test.ts', 'status': 'removed', 'patch': '@@ -1 +0,0 @@\n-it("a", () => {});'},
            code('tests/a.test.ts', 'x', removed=['it("a", () => {});', 'it("b", () => {});']),
            code('tests/a.test.ts', 'it.skip("a", () => {});'),
            code('tests/e2e/a.spec.ts', 'test.only("a", async () => {});'),
        ]
        for entry in cases:
            with self.subTest(entry=entry['patch']):
                result = judge('refactor: x', [entry])
                self.assertEqual((result['needs'], result['blocking']), (gate.PRODUCT, True))

    def test_renamed_test_case_is_not_fewer(self):
        entry = code('tests/a.test.ts', 'it("new name", () => {});', removed=['it("old name", () => {});'])
        self.assertEqual(judge('test: x', [entry])['needs'], 0)

    def test_hidden_patch_waits(self):
        self.assertEqual(judge('refactor: x', [{'filename': 'components/big.tsx', 'status': 'modified'}])['needs'], gate.PRODUCT)

    def test_a_new_feature_waits_and_so_does_any_entry_or_flag(self):
        self.assertEqual(judge('feat(board): 案例板', [code('components/board.tsx', 'x'), TEST])['needs'], gate.PRODUCT)
        for name in ['lib/features/catalog.ts', 'lib/features/registry.ts']:
            self.assertEqual(judge('refactor: x', [code(name, '    key: "case_board",')])['needs'], gate.PRODUCT)
        for line in ('    defaultRollout: "all",', "    defaultRollout: 'all',"):   # open to everyone: his own word
            self.assertEqual(judge('fix: x', [code('lib/features/registry.ts', line), TEST])['needs'], gate.OWNER_HIMSELF)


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


HEAD = 'a' * 40
OLD = 'b' * 40


def line(channel='Claude Duet ', sha=HEAD, when='2026-12-24 05:20 UTC', by=''):
    return f'合并许可：{when} 在 {channel}{by}同意，版本 {sha}'


GRADING_FIX = code('lib/services/grading.service.ts', 'const max = Math.min(score, cap);', removed=['const max = score;'])
OWNER_USER = {'login': 'AlexAnys', 'type': 'User'}


def clearance(sha, who='审查的 Claude', why='只修了满分上限的边界，老师和学生平时的用法没变', user=OWNER_USER, says='不用点头', at='2026-12-24T05:00:00Z'):
    return {'user': user, 'created_at': at, 'updated_at': at, 'body': f'审查结论\n独立审查：{who}，版本 {sha}，{says}，理由：{why}\n'}


class ReviewedFixTests(unittest.TestCase):
    """Owner 2026-12-19: fixes and tightening that touch grading or permissions need only a reader and tests:
    he states for that version that nobody has to agree to it."""

    def test_grading_and_permission_fixes_with_tests_can_be_cleared(self):
        cases = [
            ('fix(grading): 满分上限', [GRADING_FIX, TEST]),
            ('refactor(scores): 拆函数', [code('lib/metrics/scores.ts', 'x'), TEST]),
            ('fix(access): 学生只看到自己组', [code('lib/services/course-access.ts', 'x'), TEST]),
            ('fix(api): 收紧接口', [code('app/api/tasks/route.ts', 'const r = await requireRole(["teacher"]);'), TEST]),
            ('test: 补评分测试', [code('lib/services/grading.service.ts', 'x'), TEST]),
        ]
        for title, files in cases:
            with self.subTest(title=title):
                result = judge(title, files)
                self.assertEqual(result['needs'], gate.PRODUCT)
                self.assertTrue(result['clearable'], result['reasons'])

    def test_everything_else_still_waits_for_the_owner(self):
        cases = {
            '没带测试': ('fix(grading): 满分上限', [GRADING_FIX]),
            '统计也是新功能': ('feat(usage): 汇总补批改失败数', [code('lib/metrics/usage-summary.ts', 'x'), TEST]),
            '账号安全': ('fix(auth): 登录', [code('lib/auth/session.ts', 'x'), TEST]),
            '密码文件': ('fix: 改密码', [code('lib/services/password-reset.ts', 'x'), TEST]),
            '删改数据': ('fix(grading): 清旧分', [code('lib/services/grading.service.ts', 'await prisma.score.deleteMany({})'), TEST]),
            '数据库': ('fix(grading): 加列', [GRADING_FIX, code('prisma/schema.prisma', 'x'), TEST]),
            '花钱': ('fix(grading): 重批', [code('lib/services/grading.service.ts', 'await aiGenerateJSON(x)'), TEST]),
            '门禁': ('fix(grading): 规则', [GRADING_FIX, code('AGENTS.md', 'x'), TEST]),
            '普通新功能': ('feat(grades): 新抽屉', [code('components/grades/evaluation-panel.tsx', 'x'), TEST]),
            '界面打磨': ('style(grades): 间距', [code('components/grades/evaluation-panel.tsx', 'x'), TEST]),
            '测试变少': ('fix(grading): 满分上限', [GRADING_FIX, code('tests/a.test.ts', removed=['it("a", () => {});'])]),
            '门禁自身': ('fix(grading): 门禁', [GRADING_FIX, code('.github/scripts/merge_gate.py', 'x'), TEST]),
        }
        for name, (title, files) in cases.items():
            with self.subTest(name=name):
                result = judge(title, files)
                self.assertEqual((result['needs'], result['clearable']), (gate.PRODUCT, False))
        self.assertEqual(judge('fix: 文案', [code('components/a.tsx', 'x'), TEST])['needs'], 0)

def tested_fix(name, *added, removed=()):
    return judge('fix: x', [code(name, *(added or ('const x = 1;',)), removed=removed), TEST])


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
    name it knows (assertX, teacherXScope, …); only when neither fits, extend the lists in merge_gate.py. It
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

    def assertWatched(self, result, clearable=True):
        self.assertEqual((result['needs'], result['clearable']), (gate.PRODUCT, clearable), result['reasons'])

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
                self.assertWatched(tested_fix(path), clearable=False)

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
        fields = re.compile(next(pattern for pattern, reason in gate.RED_LINES if reason == gate.GRADE_SURFACE)
                            + r'|\b(scoringCriteria|correctOptionIds|maxPoints|strictnessLevel)\b')
        found = {name for name, text in server_code() if fields.search(text)}
        self.assertGreater(len(found), 40)
        for name in sorted(found - set(self.ONLY_MENTIONS)):
            with self.subTest(path=name):
                self.assertEqual(tested_fix(name)['needs'], gate.PRODUCT)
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
                        self.assertEqual(tested_fix(name)['needs'], gate.PRODUCT)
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
                self.assertEqual(removed['needs'], gate.PRODUCT)

    def test_screens_and_ordinary_work_need_nobody(self):
        shown = ['<Card releaseMode={releaseMode} className="p-4" />', '{row.reviewReason && <Badge>要复核</Badge>}',
                 'if (code === "FORBIDDEN") return "没有权限";']
        for path in ['components/instance-detail/progress-board.tsx', 'components/grades/feedback-drawer.tsx', 'app/(student)/grades/page.tsx',
                     'app/teacher/instances/[id]/page.tsx']:
            with self.subTest(path=path):
                self.assertTrue((ROOT / path).is_file())
                self.assertEqual(judge('style: 间距', [code(path, *shown)])['needs'], 0)
        for path in ['app/api/lms/announcements/route.ts', 'app/api/notifications/route.ts', 'lib/services/announcement.service.ts',
                     'lib/services/schedule.service.ts', 'lib/utils/transcript-stats.ts']:
            with self.subTest(path=path):
                self.assertTrue((ROOT / path).is_file())
                self.assertEqual(tested_fix(path)['needs'], 0)
        self.assertEqual(judge('docs: x', [code('agent_docs/teaching-mode.md', 'releaseMode，没权限返回 FORBIDDEN')])['needs'], 0)

    def test_only_layouts_check_entry_among_the_screens(self):
        checks = re.compile(r'^import (?!type\b)[^;]*?from "@/lib/(auth/(?!client-session)[^"]*|db/prisma)"', re.M)
        screens = [path for folder in ('app', 'components') for path in (ROOT / folder).rglob('*.tsx')]
        entry = {path for path in screens if checks.search(path.read_text())}
        self.assertGreater(len(entry), 2)
        for path in sorted(entry):
            name = path.relative_to(ROOT).as_posix()
            with self.subTest(path=name):
                self.assertEqual(tested_fix(name, removed=['  if (session?.user.role !== "teacher") redirect("/");'])['needs'], gate.PRODUCT)

    def test_the_new_rows_only_raise(self):
        service = code('lib/services/dashboard.service.ts', 'const x = 1;')
        # Not held before these rows: now a review is enough, whatever the kind of change.
        for title in ['perf: x', 'style: x']:
            with self.subTest(title=title):
                self.assertWatched(judge(title, [service]))
        # Already waiting for consent before these rows: a review still cannot clear it.
        self.assertWatched(judge('feat(stats): x', [service, TEST]), clearable=False)
        self.assertWatched(judge('fix: 没带测试', [service]), clearable=False)
        deletes = tested_fix('app/api/submissions/batch/route.ts', 'await prisma.submission.deleteMany({ where });')
        self.assertWatched(deletes, clearable=False)


class SecondReaderTests(unittest.TestCase):
    """An agent that did not write the change has read it (owner, 2026-12-22), whatever consent it needs."""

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

OWNER_LINE, PRODUCT_LINE = line(), line(by='由产品负责人')
FEEDBACK = {'event': 'labeled', 'label': {'name': 'teacher-feedback'}, 'created_at': '2026-12-24T04:00:00Z'}


class ConsentLineTests(unittest.TestCase):
    def test_who_agreed_when_and_to_what(self):
        when = '2026-12-24T05:20'
        self.assertEqual(gate.consents(f'说明\n\n{PRODUCT_LINE}\n{OWNER_LINE}\n\n🤖'),
                         [(gate.PRODUCT, when, HEAD), (gate.OWNER_HIMSELF, when, HEAD)])
        for text in [line('Claude Code 权限确认'), line(when='2026-12-24T05:20:00Z'),
                     f'合并许可：2026-12-24 05:20 UTC 在飞书同意，见 finsim-feedback#12，版本 {HEAD}']:
            with self.subTest(text=text):
                self.assertEqual(gate.consents(text), [(gate.OWNER_HIMSELF, when, HEAD)])

    def test_malformed_lines_do_not_count(self):
        # Whatever else stands between the channel and 同意 may turn it round, or may be somebody else's word.
        for text in ['', line(by='不'), line(by='还没有'), line(by='由协调方'), line(by='产品负责人'), line(by='经产品负责人'),
                     line('Claude Duet 核实方向时'), line('Claude Code'), line(when='2999-12-24 05:20 UTC'), '合并许可：还没有，2026-12-22 已问', '合并许可：负责人 2026-12-22 同意', line(sha=HEAD[:7]), line('微信'), line('SkyDive '),
                     line('GitHub'), line(when='12-18 15:20'), f'合并许可：2026-12-24 05:20 UTC 在飞书同意，版本 {HEAD}',
                     f'合并许可：2026-12-24 05:20 UTC 在飞书同意，见 other-repo#3，版本 {HEAD}', '> ' + OWNER_LINE]:
            with self.subTest(text=text):
                self.assertEqual(gate.consents(text), [])


class MainTests(unittest.TestCase):
    """main() on a PR: what it says, and what it does to auto-merge and the label."""

    def run_main(self, *comments, title='fix(ui): 间距', files=None, body='', labels=(), timeline=(), base='main', auto=False,
                 can_disable=True, revert=False, codex=None, repo='o/r'):
        calls = []

        def fake_run(*args, check=True):
            calls.append(args)
            return subprocess.CompletedProcess(args, 0 if can_disable or 'graphql' not in args else 1, '', '')

        def fake_json(path):
            return {'state': 'open', 'title': title, 'labels': [{'name': name} for name in labels], 'body': body,
                    'head': {'sha': HEAD, 'repo': {'full_name': repo}}, 'base': {'ref': base}, 'node_id': 'PR_x', 'draft': False,
                    'auto_merge': {'merge_method': 'squash'} if auto else None}

        def fake_pages(path, limit=30):
            if path.endswith('/files'):
                return files or [code('components/quiz/timer.tsx', 'const x = 1;'), TEST]
            return list(timeline) if path.endswith('/timeline') else [codex or summary(HEAD), *comments]

        printed = io.StringIO()
        with mock.patch.object(gate, 'run', fake_run), mock.patch.object(gate, 'gh_json', fake_json), \
                mock.patch.object(gate, 'gh_pages', fake_pages), mock.patch.object(gate, 'caught_up_with_main', lambda *_: False), \
                mock.patch.object(gate, 'is_exact_revert', lambda *_: revert), \
                mock.patch.object(sys, 'argv', ['merge_gate.py', '--repo', 'o/r', '--pr', '90']), contextlib.redirect_stdout(printed):
            gate.main()
        self.calls = [' '.join(call) for call in calls]
        written = [call for call in calls if any('/statuses/' in arg for arg in call)]
        self.assertEqual(len(written), 1)
        state, description = (next(arg.split('=', 1)[1] for arg in written[0] if arg.startswith(key)) for key in ('state=', 'description='))
        self.assertLessEqual(len(description), 140)   # GitHub cuts it there
        return state, description

    def says(self, says, who='另一个 Claude', at='2026-12-24T05:00:00Z', sha=HEAD, **more):
        return clearance(sha, who=who, says=says, at=at, **{'why': '放宽了老师能看到的班级范围', **more})

    def test_an_ordinary_fix_needs_codex_and_a_reader_of_this_version(self):
        state, why = self.run_main()
        self.assertEqual(state, 'pending')
        self.assertIn('独立审查：…', why)
        self.assertEqual(self.run_main(clearance(OLD))[0], 'pending')
        self.assertEqual(self.run_main(clearance(HEAD)), ('success', '查过就合（带测试的问题修复），Codex 已审到这一版'))
        self.assertEqual(self.run_main(clearance(HEAD), codex=summary(OLD)), ('pending', '等 Codex 审到这一版'))
        self.assertEqual(self.run_main(clearance(HEAD), base='claude-stack')[0], 'pending')   # would also open main

    def test_only_the_owners_account_can_state_it(self):
        for user in [{'login': 'someone', 'type': 'User'}, {'login': 'AlexAnys', 'type': 'Bot'}, BOT]:
            self.assertEqual(self.run_main(clearance(HEAD, user=user))[0], 'pending')
        self.assertEqual(self.run_main(clearance(HEAD), self.says('要产品负责人同意', user=BOT))[0], 'success')   # Codex only advises
        for broken in [clearance(HEAD, why='没问题'), clearance(HEAD, who='<审查者>'), clearance(HEAD, why='<为什么不用谁点头>'),
                       {'user': OWNER_USER, 'body': f'独立审查：某个 Claude，版本 {HEAD}，不用点头'}]:
            with self.subTest(body=broken['body']):
                self.assertEqual(self.run_main(broken)[0], 'pending')

    def test_a_reader_settles_a_repair_that_touches_grading(self):
        files = [GRADING_FIX, TEST]
        self.assertEqual(self.run_main(title='fix(grading): 满分上限', files=files),
                         ('pending', '等产品负责人同意这一版：碰到评分、提交或成绩公布：lib/services/grading.service.ts'))
        self.assertEqual(self.run_main(clearance(HEAD), title='fix(grading): 满分上限', files=files)[0], 'success')
        self.assertEqual(self.run_main(clearance(OLD), title='fix(grading): 满分上限', files=files)[0], 'pending')
        self.assertEqual(self.run_main(clearance(HEAD), title='fix(grading): 满分上限', files=[GRADING_FIX])[0], 'pending')   # no test

    def test_consent_is_for_this_version(self):
        page = dict(title='feat(ui): 新页面')
        self.assertEqual(self.run_main(clearance(HEAD), **page)[0], 'pending')
        self.assertIn('needs-consent', ' '.join(self.calls))
        state, why = self.run_main(clearance(HEAD), **page, body=PRODUCT_LINE, labels=['needs-consent'])
        self.assertEqual((state, why), ('success', '产品负责人已同意这一版，Codex 已审到；不自动合并，由 Agent 带 sha 手动合并'))
        self.assertTrue(any('DELETE' in call and call.endswith('/labels/needs-consent') for call in self.calls))
        self.assertEqual(self.run_main(clearance(HEAD), **page, body=line(by='由产品负责人', sha=OLD))[0], 'pending')
        self.assertEqual(self.run_main(**page, body=PRODUCT_LINE)[0], 'pending')   # agreed to, read by nobody
        self.assertEqual(self.run_main(clearance(HEAD), **page, body=PRODUCT_LINE, repo='someone/r')[0], 'pending')   # written by a stranger

    def test_what_needs_the_owner_himself_takes_both_lines(self):
        asks = self.says('要负责人本人同意', why='每批一份要多调一次模型')
        cases = [('', '等产品负责人同意这一版，还要负责人本人同意'), (PRODUCT_LINE, '等负责人本人同意这一版'), (OWNER_LINE, '等产品负责人同意这一版')]
        for body, expected in cases:
            with self.subTest(body=body):
                state, why = self.run_main(asks, body=body)
                self.assertEqual((state, why.split('：')[0]), ('pending', expected))
        self.assertEqual(self.run_main(asks, body=PRODUCT_LINE + '\n' + OWNER_LINE)[0], 'success')
        # Known by path: another entry in the list of approved database changes, and a feature opened to everyone.
        for files in ([code(gate.APPROVALS, '20261224_drop_x')], [code(gate.REGISTRY, '    defaultRollout: "all",')]):
            self.assertEqual(self.run_main(clearance(HEAD), files=[*files, TEST], body=PRODUCT_LINE)[1].split('：')[0], '等负责人本人同意这一版')
        self.assertEqual(judge('fix: x', [code(gate.APPROVALS, '# 只改说明'), TEST])['needs'], gate.PRODUCT)

    def test_an_objection_stands_until_its_writer_or_a_later_consent_settles_it(self):
        his = self.says('要产品负责人同意')
        later = clearance(HEAD, at='2026-12-24T06:00:00Z')
        # Someone else's later word does not cover it, nor under the same name: agents often call themselves alike.
        for other in (later, self.says('不用点头', at='2026-12-24T06:00:00Z')):
            self.assertEqual(self.run_main(his, other), ('pending', '等产品负责人同意这一版：独立审查（另一个 Claude）说要产品负责人同意'))
        self.assertEqual(self.run_main(dict(his, body=later['body']))[0], 'success')   # he changed his own comment
        self.assertEqual(self.run_main(his, body=PRODUCT_LINE)[0], 'success')   # 05:20, after the objection of 05:00
        self.assertEqual(self.run_main(self.says('要产品负责人同意', at='2026-12-24T05:30:00Z'), body=PRODUCT_LINE)[0], 'pending')
        # On an earlier version, and in an older comment edited since.
        self.assertEqual(self.run_main(self.says('要产品负责人同意', sha=OLD), later)[0], 'pending')
        # The owner's own line only has to come after those that ask for him: he may have said it when he asked for the change.
        both = line(when='2026-12-24 05:40 UTC', by='由产品负责人') + '\n' + line(when='2026-12-24 05:10 UTC')
        asks_him = self.says('要负责人本人同意', at='2026-12-24T05:05:00Z')
        self.assertEqual(self.run_main(asks_him, self.says('要产品负责人同意', at='2026-12-24T05:30:00Z'), body=both)[0], 'success')
        self.assertEqual(self.run_main(dict(asks_him, updated_at='2026-12-24T05:15:00Z'), body=both)[0], 'pending')
        edited = dict(his, created_at='2026-12-24T04:00:00Z', updated_at='2026-12-24T05:30:00Z')
        self.assertEqual(self.run_main(edited, body=PRODUCT_LINE)[0], 'pending')

    def test_labels_ask_and_taking_them_off_does_not_take_that_back(self):
        for more in (dict(labels=['needs-owner']), dict(labels=['teacher-feedback']), dict(timeline=[FEEDBACK]),
                     dict(labels=['core-change'], timeline=[FEEDBACK])):
            with self.subTest(more=more):
                self.assertEqual(self.run_main(clearance(HEAD), **more)[0], 'pending')
                self.assertEqual(self.run_main(clearance(HEAD), **more, body=PRODUCT_LINE)[0], 'success')

    def test_auto_merge_stays_on_only_for_a_finished_pr_that_needs_nobody(self):
        off = lambda: [i for i, call in enumerate(self.calls) if 'graphql' in call]
        self.run_main(clearance(HEAD), auto=True)
        self.assertEqual(off(), [])
        self.run_main(auto=True)
        self.assertEqual(len(off()), 1)
        agreed = dict(title='feat(ui): 新页面', body=PRODUCT_LINE, auto=True)
        self.assertEqual(self.run_main(clearance(HEAD), **agreed)[0], 'success')
        self.assertLess(off()[0], next(i for i, call in enumerate(self.calls) if '/statuses/' in call))
        self.assertEqual(self.run_main(clearance(HEAD), **agreed, can_disable=False)[0], 'pending')

    def test_an_exact_revert_needs_a_reader_but_no_consent(self):
        shrinks = [GRADING_FIX, code('tests/a.test.ts', removed=['it("a", () => {});'])]
        undo = dict(title='Revert "fix(grading): 满分上限 (#90)"', files=shrinks)
        self.assertEqual(self.run_main(clearance(HEAD), **undo)[0], 'failure')
        self.assertEqual(self.run_main(clearance(HEAD), **undo, revert=True)[0], 'success')
        self.assertEqual(self.run_main(**undo, revert=True)[0], 'pending')
        self.assertEqual(self.run_main(self.says('要产品负责人同意'), **undo, revert=True)[0], 'pending')
        # Not exact: held, whatever file it touches.
        self.assertEqual(self.run_main(clearance(HEAD), title='Revert "style: x (#90)"', files=[code('components/a.tsx', 'x')])[0], 'pending')
        for name in ['prisma/migrations/20261224_x/migration.sql', 'lib/auth/guards.ts', 'AGENTS.md', '.github/scripts/merge_gate.py',
                     'lib/services/course-access.ts']:
            with self.subTest(path=name):
                undo = dict(title='Revert "fix: x (#90)"', files=[code(name, 'x')])
                self.assertNotEqual(self.run_main(clearance(HEAD), **undo, revert=True)[0], 'success')
        guard = dict(title='Revert "fix(api): x (#90)"', files=[code('app/api/tasks/route.ts', removed=['const r = await requireRole(["teacher"]);'])])
        self.assertEqual(self.run_main(clearance(HEAD), **guard, revert=True)[0], 'pending')
        known = {reason for _, reason, _ in gate.RED_PATHS} | {reason for _, reason in gate.RED_LINES}
        self.assertLessEqual(gate.REVERT_ASKS, known | {'把功能打开给所有人'})


class ExactRevertTests(unittest.TestCase):
    def test_against_a_real_history(self):
        old = os.getcwd()
        with tempfile.TemporaryDirectory() as tmp:
            os.chdir(tmp)
            try:
                git = lambda *a: subprocess.run(['git', *a], check=True, capture_output=True, text=True).stdout.strip()
                git('init', '-q', '-b', 'main')
                git('config', 'user.email', 't@t'); git('config', 'user.name', 't')
                for text, subject in [('a\nb\nc\n', 'base'), ('a\nB\nc\n', 'fix: x (#90)'), ('a\nB\nc\nd\n', 'feat: y (#91)')]:
                    Path('f').write_text(text); git('add', 'f'); git('commit', '-qm', subject)
                git('update-ref', 'refs/remotes/origin/main', 'main')
                git('switch', '-qc', 'undo'); git('revert', '--no-edit', 'HEAD~1')
                head, title = git('rev-parse', 'HEAD'), 'Revert "fix: x (#90)"'
                for same in [title, 'Revert "fix: x"', 'Revert "fix: x" (#95)']:
                    self.assertTrue(gate.is_exact_revert(same, head))
                for other in ['Revert "feat: y (#91)"', 'Revert "fix: 没有这一份"', 'fix: x (#90)', 'Revert "Revert "fix: x (#90)""']:
                    self.assertFalse(gate.is_exact_revert(other, head))
                Path('g').write_text('more\n'); git('add', 'g'); git('commit', '-qm', 'more')
                self.assertFalse(gate.is_exact_revert(title, git('rev-parse', 'HEAD')))
            finally:
                os.chdir(old)


class MissedEditTests(unittest.TestCase):
    """Edits that passed without a question in the 2026-12-23 review although they decide accounts, data or the checks themselves."""

    def test_they_wait_for_the_owner(self):
        for name, line in [('lib/services/roster-import.service.ts', 'role: "teacher",'),
                           ('lib/validators/roster-import.schema.ts', 'password: z.string().min(1),'),
                           ('lib/services/profile.service.ts', 'data: { passwordHash: await hash(next, 4) },'),
                           ('playwright.pilot.config.ts', 'testMatch: "core-flows.spec.ts",'), ('postcss.config.mjs', 'export default {}'),
                           ('lib/services/profile.service.ts', '  .deleteMany({ where: {} });'), ('lib/services/profile.service.ts', '    .delete({'),
                           ('lib/services/profile.service.ts', '    .delete({ where: { id } });')]:
            with self.subTest(path=name, line=line):
                result = judge('fix: x', [code(name, line), TEST])
                self.assertEqual((result['needs'], result['clearable']), (gate.PRODUCT, False))
        self.assertEqual(tested_fix('lib/services/profile.service.ts', "  params.delete('page');")['needs'], 0)

    def test_a_route_called_test_is_no_test(self):
        for name in ['app/api/test/route.ts', 'lib/test/access.ts']:
            self.assertEqual(judge('refactor: x', [code(name, 'await requireAuth();')])['needs'], gate.PRODUCT)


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
        # A fork's token is read-only: such a PR gets no status until an agent dispatches the gate for it.
        self.assertIn('if: github.event.pull_request.head.repo.full_name == github.repository', self.RELAY)

    def test_rules_name_the_labels_and_status(self):
        agents = (ROOT / 'AGENTS.md').read_text()
        for name in [gate.CONTEXT, *gate.ASKING_LABELS, *gate.SAYS, '由产品负责人同意', '撤回同意']:
            with self.subTest(name=name):
                self.assertTrue(name in agents)


if __name__ == '__main__':
    unittest.main()

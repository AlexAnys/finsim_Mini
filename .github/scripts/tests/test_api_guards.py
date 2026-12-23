"""Every API handler asks who is calling. The app has no middleware behind it: a handler without a check is open to anyone.

A new route is an ordinary file to merge_gate.py, and nothing else in CI would notice that it hands out data
(2026-12-23 review). This reads the handlers one by one, so a DELETE added beside a guarded GET is seen too. What a
signed-in person may then see is still for the reviewer and the tests of that route.
"""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[3]
# requireAuth/requireRole only say who is calling: the refusal they return has to be sent back. The cron routes compare a
# server-side token, or ask for an admin.
GUARD = re.compile(r'const (\w+) = await require(?:Auth|Role)\([^;]*\);\s*if \(\1\.error\) return \1\.error;'
                   r'|x-cron-token[^}]*=== cronToken\b')
HANDLER = re.compile(r'^export (?:(?:async )?function|const|let|var) (GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\b', re.M)
FUNCTION = re.compile(r'^(?:export )?(?:default )?(?:(?:async )?function|const|let|var) (\w+)', re.M)
# Open on purpose, and why. Adding one here is a decision for the owner: this folder never merges without him.
PUBLIC = {
    'app/api/auth/register/route.ts POST': 'students register themselves, when the owner has opened that',
    'app/api/classes/route.ts GET': 'class names for the register form, only while that is open',
    'app/api/health/ready/route.ts GET': 'whether the site is up',
    'app/api/version/route.ts GET': 'which version is running',
}
ELSEWHERE = {'app/api/auth/[...nextauth]/route.ts'}   # next-auth's own sign-in handlers


def pieces(text):
    """{name: source} of the top-level functions of a file."""
    starts = list(FUNCTION.finditer(text))
    return {m.group(1): text[m.start():end] for m, end in zip(starts, [s.start() for s in starts[1:]] + [len(text)])}


def unguarded(text):
    """Handlers that neither check the caller themselves nor through a function of the same file."""
    text = re.sub(r'^\s*(//|/?\*).*$|\s//.*$', '', text, flags=re.M)
    parts = pieces(text)
    open_ones = []
    for name in HANDLER.findall(text):
        body = parts[name]
        called = [other for other in parts if other not in (name, *HANDLER.findall(text)) and re.search(rf'\breturn (?:await )?{other}\(', body)]
        if not any(GUARD.search(part) for part in [body, *(parts[other] for other in called)]):
            open_ones.append(name)
    return open_ones


class ApiGuardTests(unittest.TestCase):
    def test_every_handler_checks_the_caller_or_is_public_on_purpose(self):
        found, handlers = set(), 0
        for path in sorted(path for path in (ROOT / 'app').rglob('route.*') if path.suffix in ('.ts', '.tsx', '.js', '.jsx', '.mjs')):
            name = path.relative_to(ROOT).as_posix()
            if name in ELSEWHERE:
                continue
            text = path.read_text(encoding='utf-8')
            methods = HANDLER.findall(text)
            self.assertTrue(methods, f'{name}: no handler recognised; export it as a function so that it can be checked')
            self.assertNotRegex(text, r'(?m)^export (\{|const \{|\*)', f'{name}: handlers must be exported directly')
            handlers += len(methods)
            found |= {f'{name} {method}' for method in unguarded(text)}
        self.assertGreater(handlers, 100)   # the pattern still finds the app's handlers
        self.assertEqual(found, set(PUBLIC), '没有登录检查的接口，或名单里已经不存在的接口。检查写成：const r = await requireAuth(); if (r.error) return r.error;')

    def test_no_middleware_that_would_make_this_unnecessary(self):
        self.assertFalse([name for name in ('middleware.ts', 'proxy.ts') if (ROOT / name).exists()],
                         'a middleware now runs before the handlers: read this file again')

    def test_what_counts(self):
        check = '  const r = await requireAuth();\n  if (r.error) return r.error;\n'
        handler = lambda body, name='GET': f'export async function {name}() {{\n{body}}}\n'
        self.assertEqual(unguarded(handler(check)), [])
        self.assertEqual(unguarded(handler(check) + handler('  await prisma.user.deleteMany();\n', 'DELETE')), ['DELETE'])
        self.assertEqual(unguarded(handler(check) + 'export let DELETE = async () => {\n  return ok();\n};\n'), ['DELETE'])
        self.assertEqual(unguarded(f'async function run() {{\n{check}}}\n' + handler('  return run();\n')), [])
        self.assertEqual(unguarded(f'async function run() {{\n{check}}}\n' + handler('  return other();\n')), ['GET'])
        # Asked, but the answer is thrown away.
        for body in ['  await requireAuth();\n', '  const { session } = await requireAuth();\n', '  // const r = await requireAuth();\n',
                     '  const r = await requireAuth();\n  return data(r);\n', '  await run();\n  return data;\n', '  return data; // requireAuth()\n', '  q.headers.get("x-cron-token");\n']:
            with self.subTest(body=body):
                self.assertEqual(unguarded(f'async function run() {{\n{check}}}\n' + handler(body)), ['GET'])


if __name__ == '__main__':
    unittest.main()

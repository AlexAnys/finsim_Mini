#!/usr/bin/env python3
"""Local preview slots: each slot leases its own ports, Postgres container, uploads, secrets and AI endpoint.

Every command prints one JSON object. Exit 0 = ok, 1 = failed, 2 = refused (nothing was changed).
Guide: agent_docs/preview-slots.md
"""
import argparse
import contextlib
import fcntl
import hashlib
import json
import os
import secrets
import shutil
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import urlopen

SLOTS = (1, 2)
HOME = Path(os.environ.get('FINSIM_SLOTS_HOME', '~/.finsim-slots')).expanduser()
KEEP_ENV = ('PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'SHELL', 'TERM', 'HTTP_PROXY', 'HTTPS_PROXY',
            'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'PLAYWRIGHT_BROWSERS_PATH')
ENV_FILES = ('.env', '.env.local', '.env.development', '.env.development.local', '.env.example')
ACCOUNTS = {'admin': 'admin@finsim.edu.cn', 'teacher': 'teacher1@finsim.edu.cn', 'student': 'student1@finsim.edu.cn'}
SHOT_JS = """const {chromium}=require('playwright');const [base,page,out,email]=process.argv.slice(1);
(async()=>{const b=await chromium.launch();const p=await (await b.newContext({baseURL:base,viewport:{width:1440,height:900}})).newPage();
if(email){await p.goto('/login');await p.locator('input[type="email"]').fill(email);await p.locator('input[type="password"]').fill('password123');
await p.getByRole('button',{name:'登录',exact:true}).click();await p.waitForURL(u=>!u.pathname.startsWith('/login'));}
await p.goto(page,{waitUntil:'networkidle'});await p.screenshot({path:out,fullPage:true});console.log(p.url());await b.close();
})().catch(e=>{console.error(String(e));process.exit(1);});"""


class Refused(Exception):
    pass


def ports(n): return {'app': 3100 + 10 * n, 'db': 55400 + 10 * n, 'ai': 3180 + 10 * n}
def sdir(n): return HOME / f'slot-{n}'
def container(n): return f'finsim-slot{n}-db'
def run(cmd, **kw): return subprocess.run(cmd, capture_output=True, text=True, **kw)


def read_json(path):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None


def write_private(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), 'w') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)


def port_open(port):
    with socket.socket() as s:
        s.settimeout(0.3)
        return s.connect_ex(('127.0.0.1', port)) == 0


def alive(pid):
    if not pid:
        return False
    with contextlib.suppress(ChildProcessError, OSError):
        os.waitpid(pid, os.WNOHANG)  # reap our own exited children so they do not look alive
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def ready(port, timeout=3):
    try:
        with urlopen(f'http://127.0.0.1:{port}/api/health/ready', timeout=timeout) as r:
            return json.load(r).get('data')
    except Exception:
        return None


def toplevel(path):
    r = run(['git', '-C', str(path), 'rev-parse', '--show-toplevel'])
    if r.returncode:
        raise Refused(f'{path} is not inside a git worktree')
    return os.path.realpath(r.stdout.strip())


@contextlib.contextmanager
def lock(n):
    HOME.mkdir(parents=True, exist_ok=True)
    with open(HOME / f'slot-{n}.lock', 'a') as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Refused(f'slot {n} is busy: another slot command is running on it')
        yield


def need_lease(n):
    lease = read_json(sdir(n) / 'lease.json')
    if not lease or lease.get('state') != 'ready':
        raise Refused(f'slot {n} is not ready; run `slot.py status`')
    return lease


def started_at(pid):
    return run(['ps', '-o', 'lstart=', '-p', str(pid)]).stdout.strip()


def ours(pid, started):
    """True if pid is still the process we started (pids get reused). Compares start times, not command
    lines: `next start` renames itself to `next-server`."""
    return bool(alive(pid) and started and started_at(pid) == started)


def foreign_ports(n, lease):
    """Ports of slot n held by something this slot's lease does not own."""
    pids, starts = (lease or {}).get('pids', {}), (lease or {}).get('pidStarts', {})
    owned = {'app': lambda: ours(pids.get('app'), starts.get('app')),
             'ai': lambda: ours(pids.get('ai'), starts.get('ai')),
             'db': lambda: bool(lease and run(['docker', 'ps', '-q', '--filter', f'label=finsim.slot={n}']).stdout.strip())}
    return [f'{k}={v}' for k, v in ports(n).items() if port_open(v) and not owned[k]()]


def stop_pid(pid, started):
    """Stop a process group we started, only if it is still ours."""
    if not ours(pid, started):
        return False
    for sig, wait in ((signal.SIGTERM, 50), (signal.SIGKILL, 10)):
        with contextlib.suppress(OSError):
            os.killpg(pid, sig)
        for _ in range(wait):
            if not alive(pid):
                return True
            time.sleep(0.2)
    return True


def release(n, lease):
    done = []
    if lease:
        pids, starts = lease.get('pids', {}), lease.get('pidStarts', {})
        for key, label in (('app', 'app'), ('ai', 'mock-ai')):
            if stop_pid(pids.get(key), starts.get(key)):
                done.append(label)
    for cid in run(['docker', 'ps', '-aq', '--filter', f'label=finsim.slot={n}']).stdout.split():
        run(['docker', 'rm', '-f', cid])
        done.append('database')
    for name in ('lease.json', 'runtime.json'):
        (sdir(n) / name).unlink(missing_ok=True)
    shutil.rmtree(sdir(n) / 'uploads', ignore_errors=True)
    return done


def describe(n):
    lease, p = read_json(sdir(n) / 'lease.json'), ports(n)
    if not lease:
        return {'slot': n, 'state': 'free', 'ports': p, 'portsInUse': [k for k, v in p.items() if port_open(v)]}
    info = ready(p['app'])
    state = lease.get('state')
    if state == 'ready' and not (info and info.get('ready') and alive(lease['pids'].get('app'))):
        state = 'unhealthy'
    keep = ('worktree', 'branch', 'sha', 'wip', 'ai', 'dev', 'url', 'startedAt')
    out = dict({k: lease.get(k) for k in keep}, slot=n, state=state)
    if state != 'ready':
        out['next'] = f'from {lease["worktree"]}: `slot.py logs {n} --source app` to see why, then `slot.py start {n}` to rebuild or `slot.py clean {n}`'
    return out


def base_env():
    return {k: os.environ[k] for k in KEEP_ENV if k in os.environ}


def slot_env(wt, n, rt, ai, ai_limit):
    """Blank every key the worktree's .env files define, then set only this slot's values."""
    p, env = ports(n), base_env()
    for name in ENV_FILES:
        with contextlib.suppress(OSError):
            for line in (Path(wt) / name).read_text().splitlines():
                key = line.split('=', 1)[0].strip()
                if '=' in line and key and not key.startswith('#'):
                    env[key] = ''
    policy = Path(wt) / 'scripts/ops/text_policy.py'
    if policy.exists():
        out = run([sys.executable, str(policy), str(Path(wt) / 'lib/ai/text-model-policy.json')]).stdout
        env.update(line.split('=', 1) for line in out.splitlines() if '=' in line)
    env.update(DATABASE_URL=rt['databaseUrl'], AUTH_SECRET=rt['authSecret'], NEXTAUTH_SECRET=rt['authSecret'],
               AUTH_TRUST_HOST='true', ADMIN_KEY=rt['adminKey'], CRON_TOKEN=rt['cronToken'], APP_ENV='local',
               APP_GIT_SHA=rt['gitSha'], FILE_STORAGE_TYPE='local', FILE_STORAGE_PATH=str(sdir(n) / 'uploads'),
               PORT=str(p['app']), NEXT_TELEMETRY_DISABLED='1', ENABLE_STUDENT_SELF_REGISTRATION='true')
    if ai == 'mock':
        env.update(DEEPSEEK_API_KEY='slot-fixture', DEEPSEEK_BASE_URL=f'http://127.0.0.1:{p["ai"]}/v1',
                   AI_RATE_LIMIT_ENABLED='false')
    else:
        env.update(DEEPSEEK_BASE_URL='https://api.deepseek.com/v1', AI_RATE_LIMIT_ENABLED='true',
                   AI_RATE_LIMIT_WINDOW_MS='3600000', AI_RATE_LIMIT_MAX_PER_FEATURE=str(ai_limit))
        env.update(deepseek_secret())
    return env


def deepseek_secret():
    path, found = HOME / 'deepseek.env', {}
    with contextlib.suppress(OSError):
        for line in path.read_text().splitlines():
            key, _, value = line.partition('=')
            if key.strip() in ('DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL') and value.strip():
                found[key.strip()] = value.strip().strip('\'"')
    if not found.get('DEEPSEEK_API_KEY'):
        raise Refused(f'--ai deepseek needs DEEPSEEK_API_KEY in {path} (chmod 600); see agent_docs/preview-slots.md')
    return found


def start(a):
    n, p, d = a.slot, ports(a.slot), sdir(a.slot)
    wt = toplevel(a.worktree)
    git = lambda *args: run(['git', '-C', wt, *args]).stdout.strip()  # noqa: E731
    sha, branch = git('rev-parse', 'HEAD'), git('branch', '--show-current')
    wip = bool(git('status', '--porcelain', '--untracked-files=no'))
    # uncommitted edits change the build without changing sha/wip, so they get their own fingerprint
    source = hashlib.sha256(run(['git', '-C', wt, 'diff', 'HEAD', '--binary']).stdout.encode()).hexdigest()[:16] if wip else sha
    with lock(n):
        lease = read_json(d / 'lease.json')
        if lease and os.path.realpath(lease['worktree']) != wt:
            raise Refused(f'slot {n} is leased to {lease["worktree"]} ({lease.get("branch")}); '
                          f'release it from there with `slot.py clean {n}`')
        if lease and not a.fresh and lease.get('state') == 'ready' and (lease.get('source'), lease['ai'], lease.get('dev', False)) == (source, a.ai, a.dev) \
                and (ready(p['app']) or {}).get('ready'):
            return dict(lease, reused=True), 0
        if run(['docker', 'info'], timeout=20).returncode:
            raise Refused('Docker is not running: open Docker Desktop or OrbStack, then run start again')
        if a.ai == 'mock' and not (Path(wt) / 'tests/e2e/pilot/mock-ai-server.mjs').exists():
            raise Refused('this worktree has no tests/e2e/pilot/mock-ai-server.mjs; rebase on origin/main or use --ai deepseek')
        if a.ai == 'deepseek':
            deepseek_secret()  # refuse before touching a running slot
        busy = foreign_ports(n, lease)
        if busy:  # checked before release, so a refused rebuild leaves the current slot running
            raise Refused('ports already in use by another process: ' + ', '.join(busy) +
                          f' (find it with `lsof -nP -iTCP:{busy[0].split("=")[1]} -sTCP:LISTEN`); nothing was changed')
        release(n, lease)
        for _ in range(10):
            if not any(port_open(v) for v in p.values()):
                break
            time.sleep(0.5)
        else:
            raise RuntimeError('the old slot was released but its ports are still busy; run `slot.py status`')
        rt = dict(token=secrets.token_hex(8), dbPassword=secrets.token_hex(16), authSecret=secrets.token_hex(32),
                  cronToken=secrets.token_hex(16), adminKey=secrets.token_hex(12), gitSha='development' if wip else sha)
        rt['databaseUrl'] = f'postgresql://finsim:{rt["dbPassword"]}@127.0.0.1:{p["db"]}/finsim_slot{n}'
        env = slot_env(wt, n, rt, a.ai, a.ai_limit)
        (d / 'uploads').mkdir(parents=True, exist_ok=True)
        write_private(d / 'runtime.json', rt)
        lease = dict(slot=n, state='starting', worktree=wt, branch=branch, sha=sha, wip=wip, source=source, ai=a.ai, dev=a.dev, ports=p,
                     url=f'http://slot{n}.localhost:{p["app"]}', container=container(n), pids={},
                     logs={k: str(d / f'{k}.log') for k in ('setup', 'app', 'ai')},
                     startedAt=time.strftime('%Y-%m-%dT%H:%M:%S%z'))
        write_private(d / 'lease.json', lease)
        try:
            return launch(a, n, wt, env, rt, lease), 0
        except Exception:
            release(n, read_json(d / 'lease.json'))
            raise


def launch(a, n, wt, env, rt, lease):
    p, d = lease['ports'], sdir(n)
    bin_ = lambda name: str(Path(wt) / 'node_modules/.bin' / name)  # noqa: E731
    with open(d / 'setup.log', 'w') as log:
        def step(cmd, timeout=1200):
            log.write('$ ' + ' '.join(cmd) + '\n')
            log.flush()
            if subprocess.run(cmd, cwd=wt, env=env, stdout=log, stderr=subprocess.STDOUT, timeout=timeout).returncode:
                raise RuntimeError(f'`{" ".join(cmd[:3])}` failed; see {d / "setup.log"}')
        if not (Path(wt) / 'node_modules').exists():
            step(['npm', 'ci', '--no-audit', '--no-fund'])
        r = run(['docker', 'run', '-d', '--name', container(n), '--label', f'finsim.slot={n}',
                 '--label', f'finsim.slot.token={rt["token"]}', '-p', f'127.0.0.1:{p["db"]}:5432',
                 '-e', f'POSTGRES_DB=finsim_slot{n}', '-e', 'POSTGRES_USER=finsim',
                 '-e', f'POSTGRES_PASSWORD={rt["dbPassword"]}', 'postgres:16-alpine'])
        if r.returncode:
            raise RuntimeError('docker run failed: ' + r.stderr.strip()[-300:])
        probe = ['docker', 'exec', container(n), 'pg_isready', '-h', '127.0.0.1', '-U', 'finsim', '-d', f'finsim_slot{n}']
        if not any(run(probe).returncode == 0 or time.sleep(1) for _ in range(90)):
            raise RuntimeError('postgres did not become ready within 90s')
        step([bin_('prisma'), 'generate'])
        step([bin_('prisma'), 'migrate', 'deploy'])
        step([bin_('tsx'), 'prisma/seed.ts'])
        if not a.dev:  # same compiled server as CI pilot: no first-visit compile lag, build errors surface here
            step(['node', 'node_modules/next/dist/bin/next', 'build'])

    def spawn(key, cmd, extra=None):
        out = open(d / f'{key}.log', 'w')
        proc = subprocess.Popen(cmd, cwd=wt, env=dict(env, **(extra or {})), stdout=out, stderr=subprocess.STDOUT,
                                start_new_session=True)
        lease['pids'][key] = proc.pid
        lease.setdefault('pidStarts', {})[key] = started_at(proc.pid)
        write_private(d / 'lease.json', lease)
        return proc
    if a.ai == 'mock':
        spawn('ai', ['node', 'tests/e2e/pilot/mock-ai-server.mjs'], {'PILOT_MOCK_AI_PORT': str(p['ai'])})
    app = spawn('app', ['node', 'node_modules/next/dist/bin/next', 'dev' if a.dev else 'start',
                        '--hostname', '127.0.0.1', '-p', str(p['app'])])
    deadline, info = time.time() + a.timeout, None
    while time.time() < deadline and app.poll() is None:
        info = ready(p['app'], timeout=30)
        if info and info.get('ready'):
            break
        time.sleep(2)
    if not (info and info.get('ready')):
        raise RuntimeError(f'app not ready within {a.timeout}s; see {lease["logs"]["app"]}')
    if info.get('gitSha') != rt['gitSha']:
        raise RuntimeError(f'app reports gitSha {info.get("gitSha")}, expected {rt["gitSha"]}')
    lease.update(state='ready', databaseHash=info.get('databaseHash'), configHash=info.get('configHash'))
    write_private(d / 'lease.json', lease)
    return lease


def check(a):
    n = a.slot
    lease, rt = need_lease(n), read_json(sdir(n) / 'runtime.json')
    p, problems = lease['ports'], []
    info = ready(p['app'], timeout=30) or {}
    if not info.get('ready'):
        problems.append('app is not ready')
    if info and info.get('gitSha') != rt['gitSha']:
        problems.append(f'gitSha is {info.get("gitSha")}, lease says {rt["gitSha"]}: the slot is serving other code')
    if info and info.get('databaseHash') != lease['databaseHash']:
        problems.append('databaseHash changed: the app is talking to another database')
    result = dict(slot=n, sha=lease['sha'], wip=lease['wip'], identity='fail' if problems else 'pass', problems=problems)
    if problems or a.suite == 'identity':
        return result, 1 if problems else 0
    if lease['ai'] != 'mock':
        raise Refused('the pilot suite needs a slot started with --ai mock (deterministic and free)')
    env = dict(base_env(), PILOT_BASE_URL=f'http://127.0.0.1:{p["app"]}', PILOT_DATABASE_URL=rt['databaseUrl'],
               PILOT_MOCK_AI_URL=f'http://127.0.0.1:{p["ai"]}', FILE_STORAGE_PATH=str(sdir(n) / 'uploads'))
    if not lease['wip']:
        env['PLAYWRIGHT_EXPECTED_SHA'] = lease['sha']
    path = sdir(n) / 'check.log'
    with open(path, 'w') as log:
        cmd = [str(Path(lease['worktree']) / 'node_modules/.bin/playwright'), 'test', '--config=playwright.pilot.config.ts']
        code = subprocess.run(cmd + (['-g', a.grep] if a.grep else []), cwd=lease['worktree'], env=env,
                              stdout=log, stderr=subprocess.STDOUT).returncode
    text = redact(n, path.read_text())
    failed = sorted({line.split('\u203a', 1)[-1].rsplit(' (', 1)[0].strip() for line in text.splitlines() if '\u2718' in line})
    result.update(suite='pilot', passed=code == 0, failed=failed, log=str(path), tail=text.splitlines()[-12:],
                  report=str(Path(lease['worktree']) / 'playwright-report/pilot'))
    if failed:
        result['next'] = 'read the log, fix, then re-run only these: check %d --grep "<part of a title>"' % n
    return result, 0 if code == 0 else 1


def preview(a):
    n = a.slot
    lease, app = need_lease(n), ports(a.slot)['app']
    result = dict(slot=n, url=lease['url'] + a.page, fallbackUrl=f'http://127.0.0.1:{app}{a.page}', ai=lease['ai'],
                  sha=lease['sha'], wip=lease['wip'], accounts=ACCOUNTS, password='password123')
    if a.shot:
        out = sdir(n) / 'shots' / time.strftime(f'%Y%m%d-%H%M%S-{a.login or "anon"}.png')
        out.parent.mkdir(parents=True, exist_ok=True)
        r = run(['node', '-e', SHOT_JS, f'http://127.0.0.1:{app}', a.page, str(out), ACCOUNTS.get(a.login, '')],
                cwd=lease['worktree'], env=base_env(), timeout=180)
        if r.returncode:
            return dict(result, error=r.stderr.strip()[-400:]), 1
        result.update(screenshot=str(out), landedOn=r.stdout.strip())
    return result, 0


def redact(n, text):
    rt = read_json(sdir(n) / 'runtime.json') or {}
    values = [rt[k] for k in ('databaseUrl', 'dbPassword', 'authSecret', 'cronToken', 'adminKey') if rt.get(k)]
    with contextlib.suppress(Refused):
        values.append(deepseek_secret()['DEEPSEEK_API_KEY'])
    for value in values:
        text = text.replace(value, '***')
    return text


def logs(a):
    n = a.slot
    if a.source == 'db':
        r = run(['docker', 'logs', '--tail', str(a.lines), container(n)])
        path, text = container(n), r.stdout + r.stderr
    else:
        path = sdir(n) / f'{a.source}.log'
        text = path.read_text(errors='replace') if path.exists() else ''
    lines = [line for line in redact(n, text).splitlines() if not a.grep or a.grep.lower() in line.lower()]
    return dict(slot=n, source=a.source, path=str(path), lines=lines[-a.lines:]), 0


def clean(a):
    n = a.slot
    with lock(n):
        lease = read_json(sdir(n) / 'lease.json')
        if lease and not a.force and os.path.realpath(lease['worktree']) != toplevel(a.worktree):
            raise Refused(f'slot {n} belongs to {lease["worktree"]}; run clean from there, or pass --force')
        done = release(n, lease)
    busy = [f'{k}={v}' for k, v in ports(n).items() if port_open(v)]
    return dict(slot=n, released=done, portsStillInUse=busy), 1 if busy else 0


def status(a):
    return dict(slots=[describe(n) for n in SLOTS], home=str(HOME)), 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest='cmd', required=True)
    sub.add_parser('status')
    for name in ('start', 'check', 'preview', 'logs', 'clean'):
        sp = sub.add_parser(name)
        sp.add_argument('slot', type=int, choices=SLOTS)
        if name in ('start', 'clean'):
            sp.add_argument('--worktree', default='.')
    sp = sub.choices['start']
    sp.add_argument('--ai', choices=('mock', 'deepseek'), default='mock')
    sp.add_argument('--ai-limit', type=int, default=30, help='AI calls per user per feature per hour (deepseek only)')
    sp.add_argument('--fresh', action='store_true', help='rebuild even if the slot already serves this commit')
    sp.add_argument('--dev', action='store_true', help='next dev with hot reload instead of a production build')
    sp.add_argument('--timeout', type=int, default=300)
    sub.choices['check'].add_argument('--suite', choices=('identity', 'pilot'), default='pilot')
    sub.choices['check'].add_argument('--grep', help='only run pilot tests whose title matches (playwright -g)')
    sub.choices['preview'].add_argument('--page', default='/')
    sub.choices['preview'].add_argument('--shot', action='store_true')
    sub.choices['preview'].add_argument('--login', choices=tuple(ACCOUNTS))
    sub.choices['logs'].add_argument('--source', choices=('app', 'ai', 'db', 'setup', 'check'), default='app')
    sub.choices['logs'].add_argument('--lines', type=int, default=200)
    sub.choices['logs'].add_argument('--grep')
    sub.choices['clean'].add_argument('--force', action='store_true')
    a, began = ap.parse_args(), time.time()
    try:
        result, code = globals()[a.cmd](a)
    except Refused as e:
        result, code = dict(refused=True, error=str(e)), 2
    except Exception as e:  # noqa: BLE001 - reported as JSON for agents
        result, code = dict(error=str(e)), 1
    result = dict(ok=code == 0, **result, seconds=round(time.time() - began, 1))
    print(json.dumps(result, ensure_ascii=False, indent=1))
    with contextlib.suppress(OSError):
        HOME.mkdir(parents=True, exist_ok=True)
        with open(HOME / 'timings.jsonl', 'a') as f:
            f.write(json.dumps(dict(at=time.strftime('%Y-%m-%dT%H:%M:%S%z'), cmd=a.cmd, slot=getattr(a, 'slot', None),
                                    exit=code, seconds=result['seconds'])) + '\n')
    sys.exit(code)


if __name__ == '__main__':
    main()

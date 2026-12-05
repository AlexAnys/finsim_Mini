#!/usr/bin/env python3
"""Health checks around a release switch (runs on the server's Python 3.6).

candidate URL SHA  -- the new image, started beside the live one, must be database-ready at SHA,
                      render /login and serve a static asset it references. Nothing switches otherwise.
watch URL SHA      -- after the switch, probe for --seconds; --max-failures consecutive misses exit 1,
                      which makes deploy-release.sh roll back to the previous release.
"""
import argparse
import json
import re
import sys
import time
from urllib.request import urlopen

ASSET = re.compile(r'/_next/static/[^"\'\s]+\.(?:js|css)')


def fetch(url, timeout=8):
    with urlopen(url, timeout=timeout) as response:
        return response.status, response.read()


def ready(base, sha):
    try:
        status, body = fetch(base + '/api/health/ready')
        data = json.loads(body.decode()).get('data', {})
    except (OSError, ValueError):
        return False
    return status == 200 and data.get('ready') is True and data.get('app') == 'finsim' and data.get('gitSha') == sha


def page_ok(base):
    try:
        status, body = fetch(base + '/login')
        asset = ASSET.search(body.decode('utf-8', 'replace'))
        return status == 200 and asset is not None and fetch(base + asset.group(0))[0] == 200
    except OSError:
        return False


def candidate(base, sha, attempts=24, delay=5, sleep=time.sleep):
    for attempt in range(attempts):
        if ready(base, sha):
            if page_ok(base):
                return 'candidate %s is ready and renders /login' % sha
            raise SystemExit('candidate %s is ready but /login or its assets failed' % sha)
        if attempt + 1 < attempts:
            sleep(delay)
    raise SystemExit('candidate %s never became database-ready; live version untouched' % sha)


def watch(base, sha, seconds, interval=10, max_failures=3, sleep=time.sleep):
    failures = 0
    for _ in range(max(1, int(seconds // interval))):
        if ready(base, sha) and page_ok(base):
            failures = 0
        else:
            failures += 1
            print('live check failed (%d/%d)' % (failures, max_failures), file=sys.stderr)
            if failures >= max_failures:
                raise SystemExit('live %s failed %d checks in a row; rolling back' % (sha, failures))
        sleep(interval)
    return 'live %s stayed healthy for %ds' % (sha, seconds)


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('mode', choices=['candidate', 'watch'])
    p.add_argument('url')
    p.add_argument('sha')
    p.add_argument('--seconds', type=int, default=300)
    a = p.parse_args()
    base = a.url.rstrip('/')
    print(candidate(base, a.sha) if a.mode == 'candidate' else watch(base, a.sha, a.seconds))

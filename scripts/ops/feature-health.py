#!/usr/bin/env python3
"""Print whether core features are failing in a row, as JSON for .github/scripts/feature_watch_notify.py.

Run on the server:  python3 <root>/current/scripts/ops/feature-health.py <root> production|staging
Calls the app's own /api/cron/feature-health on localhost with the private CRON_TOKEN (like cron.py) and adds when
the running version was deployed. The output has feature names, counts, times and error classes only: no names,
e-mail addresses, ids or raw error text, because it ends up on a public GitHub issue. Python 3.6 on the server.
"""
import argparse
import json
from pathlib import Path
from urllib.request import Request, urlopen


def token(root):
    for line in (root / '.env').read_text().splitlines():
        if line.startswith('CRON_TOKEN='):
            return line.split('=', 1)[1].strip().strip("'\"")
    raise SystemExit('CRON_TOKEN missing')


def read(path):
    try:
        return path.read_text().strip()[:64]
    except OSError:
        return ''


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('root', type=Path)
    parser.add_argument('environment', choices=['production', 'staging'])
    parser.add_argument('--port', type=int, help='for local checks; defaults to the port of the environment')
    args = parser.parse_args()
    port = args.port or (3000 if args.environment == 'production' else 3001)
    request = Request('http://127.0.0.1:%d/api/cron/feature-health' % port, headers={'x-cron-token': token(args.root)})
    with urlopen(request, timeout=60) as response:
        payload = json.load(response)
    if payload.get('success') is not True:
        raise SystemExit('feature health failed: ' + str(payload.get('error', {}).get('code')))
    print(json.dumps({'health': payload['data'], 'deployedAt': read(args.root / 'last-deployed-at')}, ensure_ascii=False))


if __name__ == '__main__':
    main()

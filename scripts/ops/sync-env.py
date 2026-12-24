#!/usr/bin/env python3
"""Create a private candidate env file; preserve unspecified existing settings."""
import argparse
import os
from pathlib import Path
import re

# Which text model runs is decided in lib/ai/text-model.ts alone. Servers set up before 2026-12-24 still carry these.
RETIRED = re.compile(r'AI_([A-Z]+_)*(PROVIDER|MODEL)|(DEEPSEEK|MIMO|QWEN|OPENAI|GEMINI)_MODEL')


def sync(source, target, root, sha, environment):
    lines = Path(source).read_text().splitlines()
    existing = dict(line.split('=', 1) for line in lines if '=' in line)
    updates = {key: os.environ[key] for key in ['CRON_TOKEN', 'FEEDBACK_DOORBELL_GH_TOKEN', 'DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL', 'OPENAI_API_KEY',
               'OPENAI_BASE_URL', 'GEMINI_API_KEY', 'GEMINI_BASE_URL'] if os.environ.get(key)}
    for value in updates.values():
        if '\n' in value or '\r' in value: raise ValueError('multiline runtime setting is not supported')
    updates.update(APP_GIT_SHA=sha, APP_ENV=environment, FINSIM_BUILD_CONTEXT=str(Path(root).resolve() / 'current'))
    if not (updates.get('CRON_TOKEN') or existing.get('CRON_TOKEN', '').strip(' "\'')):
        raise ValueError('CRON_TOKEN must be configured before deploying scheduled jobs')
    kept = [line for line in lines if line.split('=', 1)[0] not in updates and not RETIRED.fullmatch(line.split('=', 1)[0])]
    # Compose interpolates $ in unquoted values; single quotes preserve secrets literally.
    for key, value in updates.items():
        if "'" in value: raise ValueError('single quote in deployment setting is unsupported')
        kept.append(key + "='" + value + "'")
    destination=Path(target);destination.write_text('\n'.join(kept)+'\n');destination.chmod(0o600)


if __name__ == '__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for name in ['source','target','root','sha','environment']:p.add_argument(name)
    a=p.parse_args();sync(a.source,a.target,a.root,a.sha,a.environment)

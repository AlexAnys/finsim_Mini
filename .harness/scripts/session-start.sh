#!/usr/bin/env bash
set -euo pipefail
ROOT="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}"
printf 'FinSim: follow AGENTS.md and CLAUDE.md. Current multi-role task, if any:\n'
python3 "$ROOT/.harness/scripts/task_state.py" --root "$ROOT" show

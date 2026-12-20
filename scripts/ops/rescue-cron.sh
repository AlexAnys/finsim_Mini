#!/usr/bin/env bash
# Server cron entry for rescue.sh, every 5 minutes (installed by install-schedule.sh for production), so recovery
# does not wait on GitHub's best-effort schedule (2026-12-20: a new scheduled workflow did not fire for hours).
# A run that rescued (10) or needs a person (20) is appended to rescue-events.log; production-watch.yml reports
# new entries on GitHub (rescue-report.sh). Output holds states, sizes and times only.
set -uo pipefail
ROOT="${1:-/opt/finsim}"
out="$(bash "$ROOT/current/scripts/ops/rescue.sh" 2>&1)"
rc=$?
printf '%s\n' "$out" > "$ROOT/rescue-last.log"
if (( rc == 10 || rc == 20 )); then
  printf '=== code=%s\n%s\n' "$rc" "$out" >> "$ROOT/rescue-events.log"
fi
exit 0

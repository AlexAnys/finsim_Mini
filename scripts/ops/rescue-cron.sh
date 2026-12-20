#!/usr/bin/env bash
# Server cron entry for rescue.sh, every 5 minutes (installed by install-schedule.sh for production), so recovery
# does not wait on GitHub's best-effort schedule (2026-12-20: a new scheduled workflow did not fire for hours).
# A run that rescued (10) or needs a person (20) is appended to rescue-events.log for production-watch.yml to
# report (rescue-report.sh): a change of state at once, the same state again at most once an hour, so a problem
# that lasts does not mention the owner every few minutes. Output holds states, sizes and times only.
set -uo pipefail
ROOT="${1:-/opt/finsim}"
REPEAT_SECONDS="${REPEAT_SECONDS:-3600}"
out="$(bash "$ROOT/current/scripts/ops/rescue.sh" 2>&1)"
rc=$?
printf '%s\n' "$out" > "$ROOT/rescue-last.log"
last_rc=0; last_at=0
read -r last_rc last_at < "$ROOT/rescue-state" 2>/dev/null || true
[[ "$last_rc" =~ ^[0-9]+$ && "$last_at" =~ ^[0-9]+$ ]] || { last_rc=0; last_at=0; }
now="$(date +%s)"
if (( (rc == 10 || rc == 20) && (rc != last_rc || now - last_at >= REPEAT_SECONDS) )); then
  printf '=== code=%s\n%s\n' "$rc" "$out" >> "$ROOT/rescue-events.log"
  last_at="$now"
fi
printf '%s %s\n' "$rc" "$last_at" > "$ROOT/rescue-state"
exit 0

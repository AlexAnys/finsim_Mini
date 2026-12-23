#!/usr/bin/env bash
# Server cron entry for rescue.sh, every 5 minutes (installed by install-schedule.sh for production), so recovery
# does not wait on GitHub's best-effort schedule (2026-12-20: a new scheduled workflow did not fire for hours).
# A run that rescued (10) or needs a person (20) is appended to rescue-events.log for production-watch.yml to
# report (rescue-report.sh): a change of state at once, the same state again at most once an hour, so a problem
# that lasts does not mention the owner every few minutes. Output holds states, sizes and times only.
set -uo pipefail
ROOT="${1:-/opt/finsim}"
REPEAT_SECONDS="${REPEAT_SECONDS:-3600}"
# A backstop for a rescue that never ends: found in review on 2026-12-23 and reproduced with a fake Docker that never
# answers. The run kept the rescue lock and the deploy lock, later runs stepped aside with 0, nobody was told. Every wait in rescue.sh has its own limit; at
# worst they add up to about 2940 seconds: checks before and after 365 (each: site 3 x (5 + 20 + 10), entry
# 3 x 20, state 25), build lock 180, engine restart 395 (docker info 40, image lock 120, restart 130, wait 105),
# docker-cleanup 1510, start and restart of the web app 490 (2 x 130, two site checks, sleep 20). 3300 leaves room.
# Past it the run is stopped and counts as "needs a person". A run that steps aside for another one still
# leaves with 0: within this limit that is normal.
LIMIT_SECONDS="${RESCUE_LIMIT_SECONDS:-3300}"
# In memory (tmpfs), not under $ROOT: a full disk is one of the things a rescue is for, and its first lines must not be lost.
run="$(mktemp -p /run/lock finsim-rescue-run.XXXXXX 2>/dev/null || mktemp 2>/dev/null)"
[[ -n "$run" ]] || run=/dev/null   # nowhere to write: rescuing still matters more than its report
# In its own session: commands under `timeout` get their own process group, the session reaches them all.
setsid bash "$ROOT/current/scripts/ops/rescue.sh" > "$run" 2>&1 &
pid=$!
while kill -0 "$pid" 2>/dev/null && (( SECONDS < LIMIT_SECONDS )); do sleep 0.5; done
if kill -0 "$pid" 2>/dev/null; then
  pkill -TERM -s "$pid"; sleep 5; pkill -KILL -s "$pid"; kill -KILL "$pid" 2>/dev/null   # with them go the locks they held
  wait "$pid" 2>/dev/null
  rc=20
  out="$(cat "$run")
需要人处理：值守跑了 $((LIMIT_SECONDS / 60)) 分钟还没结束，已强行停止（连同它启动的命令），这一轮没有做完。卡在上面最后一行之后的那一步，多半是 Docker 没有反应；下一轮会再试。"
else
  wait "$pid"; rc=$?
  out="$(cat "$run")"
fi
[[ "$run" == /dev/null ]] || rm -f "$run"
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

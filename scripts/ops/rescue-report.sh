#!/usr/bin/env bash
# Print rescue events the server cron recorded since the last report, then mark them reported.
# Run by production-watch.yml over ssh. Exit 0 none, 10 something was rescued, 20 a person is needed.
set -uo pipefail
ROOT="${ROOT:-/opt/finsim}"
log="$ROOT/rescue-events.log"; mark="$ROOT/rescue-events.reported"
[[ -s "$log" ]] || exit 0
size="$(stat -c %s "$log")"; done="$(cat "$mark" 2>/dev/null || echo 0)"
[[ "$done" =~ ^[0-9]+$ ]] || done=0
(( done > size )) && done=0   # the log was replaced
(( size > done )) || exit 0
new="$(tail -c +"$((done + 1))" "$log" | head -c "$((size - done))")"
echo "== 服务器定时值守记下的情况"
printf '%s\n' "$new"
printf '%s\n' "$size" > "$mark"
grep -q '^=== code=20' <<< "$new" && exit 20
grep -q '^=== code=10' <<< "$new" && exit 10
exit 0

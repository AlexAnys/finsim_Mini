#!/usr/bin/env bash
# Print rescue events the server cron recorded since the last acknowledged report. Run by production-watch.yml
# over ssh. Exit 0 none, 10 something was rescued, 20 a person is needed. Whole records only, at most
# LIMIT_BYTES at a time (the notification has a size limit); the last line, ACK_OFFSET=<n>, covers exactly what
# was printed, and the workflow passes it back with --ack <n> once the owner has been told. Until then the same
# events are printed again, so a failed notification is retried rather than lost.
set -uo pipefail
ROOT="${ROOT:-/opt/finsim}"
log="$ROOT/rescue-events.log"; mark="$ROOT/rescue-events.reported"
if [[ "${1:-}" == --ack ]]; then
  [[ "${2:-}" =~ ^[0-9]+$ ]] || { echo "usage: rescue-report.sh --ack <offset>" >&2; exit 2; }
  printf '%s\n' "$2" > "$mark"
  exit 0
fi
[[ -s "$log" ]] || exit 0
done="$(cat "$mark" 2>/dev/null || echo 0)"
[[ "$done" =~ ^[0-9]+$ ]] || done=0
python3 - "$log" "$done" "${LIMIT_BYTES:-3000}" <<'PY'
import sys
path, done, limit = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
data = open(path, 'rb').read()
if done > len(data):          # the log was replaced
    done = 0
rest = data[done:]
if not rest:
    sys.exit(0)
end = len(rest)
if end > limit:               # cut at the last record that still fits; always at least one whole record
    cut = rest.rfind(b'\n=== code=', 0, limit)
    if cut < 0:
        cut = rest.find(b'\n=== code=', 1)
    end = cut + 1 if cut >= 0 else len(rest)
text = rest[:end].decode('utf-8', 'replace')
print('== 服务器定时值守记下的情况')
print(text, end='' if text.endswith('\n') else '\n')
if end < len(rest):
    print('（还有更晚的记录，下次检查时再报）')
print('ACK_OFFSET=%d' % (done + end))
sys.exit(20 if '\n=== code=20' in '\n' + text else 10 if '\n=== code=10' in '\n' + text else 0)
PY

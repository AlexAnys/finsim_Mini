# Read-only: how much did the production site suffer between 12-19 evening and the 12-20 repair? Counts only.
set +e
W0=2026-12-19T12:00:00; W1=2026-12-20T04:00:00
hourly() { awk -v tag="$1" '{t=substr($1,1,13); gsub(/T/," ",t); print t}' | while read -r d h; do date -d "$d $h:00 UTC" '+%m-%d %H' ; done | sort | uniq -c | awk -v tag="$1" '{print $2, $3 ":00 CST", tag, $1}'; }
echo "== activity per hour (CST) in the database: page opens / people / AI calls (failed, stuck) / submissions saved / quiz saves"
docker exec finsim-postgres psql -U finsim -d finsim -AF ' ' -c "
WITH h AS (SELECT generate_series(timestamp '2026-12-19 12:00', timestamp '2026-12-20 04:00', interval '1 hour') AS t)
SELECT to_char(h.t + interval '8 hours','MM-DD HH24') AS cst,
 (SELECT count(*) FROM \"UsageEvent\" u WHERE u.\"createdAt\" >= h.t AND u.\"createdAt\" < h.t + interval '1 hour') AS opens,
 (SELECT count(DISTINCT u.\"userId\") FROM \"UsageEvent\" u WHERE u.\"createdAt\" >= h.t AND u.\"createdAt\" < h.t + interval '1 hour') AS people,
 (SELECT count(*) FROM \"AiRun\" a WHERE a.\"createdAt\" >= h.t AND a.\"createdAt\" < h.t + interval '1 hour') AS ai,
 (SELECT count(*) FROM \"AiRun\" a WHERE a.\"createdAt\" >= h.t AND a.\"createdAt\" < h.t + interval '1 hour' AND a.status = 'failed') AS ai_failed,
 (SELECT count(*) FROM \"AiRun\" a WHERE a.\"createdAt\" >= h.t AND a.\"createdAt\" < h.t + interval '1 hour' AND a.status = 'running') AS ai_stuck,
 (SELECT count(*) FROM \"Submission\" s WHERE s.\"updatedAt\" >= h.t AND s.\"updatedAt\" < h.t + interval '1 hour') AS subs,
 (SELECT count(*) FROM \"QuizAttempt\" q WHERE q.\"updatedAt\" >= h.t AND q.\"updatedAt\" < h.t + interval '1 hour') AS quiz
FROM h ORDER BY 1;" 2>&1 | tail -20
echo "== same 16 hours on earlier weekends (totals: opens people ai subs quiz)"
for d in 2026-12-12 2026-12-05; do docker exec finsim-postgres psql -U finsim -d finsim -AtF ' ' -c "
SELECT '$d', (SELECT count(*) FROM \"UsageEvent\" WHERE \"createdAt\" >= timestamp '$d 12:00' AND \"createdAt\" < timestamp '$d 12:00' + interval '16 hours'),
 (SELECT count(DISTINCT \"userId\") FROM \"UsageEvent\" WHERE \"createdAt\" >= timestamp '$d 12:00' AND \"createdAt\" < timestamp '$d 12:00' + interval '16 hours'),
 (SELECT count(*) FROM \"AiRun\" WHERE \"createdAt\" >= timestamp '$d 12:00' AND \"createdAt\" < timestamp '$d 12:00' + interval '16 hours'),
 (SELECT count(*) FROM \"Submission\" WHERE \"updatedAt\" >= timestamp '$d 12:00' AND \"updatedAt\" < timestamp '$d 12:00' + interval '16 hours'),
 (SELECT count(*) FROM \"QuizAttempt\" WHERE \"updatedAt\" >= timestamp '$d 12:00' AND \"updatedAt\" < timestamp '$d 12:00' + interval '16 hours');" 2>&1; done
echo "== production database log, per hour (counts only)"
timeout 120 docker logs -t --since $W0 --until $W1 finsim-postgres 2>&1 | awk '
  /No space left|could not write|could not extend/ {k="no-space"} /PANIC/ {k="panic"} /FATAL/ {k="fatal"} / ERROR: / {k="error"}
  /starting up|in recovery|redo starts|redo done|not properly shut down|database system is ready/ {k="restart/recovery"}
  k {print $1, k; k=""}' | while read -r ts k; do echo "$(date -d "${ts%%.*}Z" '+%m-%d %H'):00 CST $k"; done | sort | uniq -c
echo "== production app log, per hour (counts only)"
timeout 120 docker logs -t --since $W0 --until $W1 finsim-app 2>&1 | awk '
  /Can.t reach database|ECONNREFUSED|P1001|P1017|closed the connection/ {k="db-unreachable"}
  /Timed out fetching a new connection|P2024|readiness timeout/ {k="db-timeout"}
  /ENOSPC|No space left/ {k="no-space"}
  /PrismaClient|prisma\./ && !k {k="other-db-error"}
  k {print $1, k; k=""}' | while read -r ts k; do echo "$(date -d "${ts%%.*}Z" '+%m-%d %H'):00 CST $k"; done | sort | uniq -c
echo "(app log lines in window: $(timeout 120 docker logs --since $W0 --until $W1 finsim-app 2>&1 | wc -l))"
echo "== proxy errors to the production site, per hour"
timeout 120 docker logs --since $W0 --until $W1 finsim-caddy 2>&1 | grep '"host":"finsim.anlanai.cn"' | grep -oE '"ts":[0-9.]+' | cut -d: -f2 | while read -r t; do date -d "@${t%%.*}" '+%m-%d %H'; done | sort | uniq -c | awk '{print $1, $2, $3 ":00 CST"}'
echo "== database health now"; docker inspect finsim-postgres -f '{{.State.Health.Status}} streak={{.State.Health.FailingStreak}}'

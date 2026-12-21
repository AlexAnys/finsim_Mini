#!/usr/bin/env bash
# Read-only check before a class-sized use of the production site (2026-12-21).
# Changes nothing: no restart, no cleanup, no build, no lock taken. Output is public: counts, sizes, times only.
set -u
ROOT=/opt/finsim
mask() { sed -E 's/\b([0-9]{1,3}\.){3}[0-9]{1,3}\b/x.x.x.x/g'; }
cst() { TZ=Asia/Shanghai date '+%F %T CST'; }
echo "time $(cst)"; uptime

echo; echo "== 1. production site and database"
for i in 1 2 3; do
  curl -sS -m 15 -o /tmp/r.out -w "entry 127.0.0.1:443 -> %{http_code} %{time_total}s  " --resolve finsim.anlanai.cn:443:127.0.0.1 https://finsim.anlanai.cn/api/health/ready 2>&1 | tail -1
  grep -oE '"(ready|gitSha)":("[0-9a-f]{7}|[a-z]+)' /tmp/r.out | tr '\n' ' '; echo
done
curl -sS -m 15 -o /dev/null -w "login page via entry -> %{http_code} %{time_total}s %{size_download}B\n" --resolve finsim.anlanai.cn:443:127.0.0.1 https://finsim.anlanai.cn/login 2>&1 | tail -1
rm -f /tmp/r.out
for n in finsim-app finsim-postgres finsim-caddy; do
  docker inspect "$n" -f '{{.Name}} {{.State.Status}} health={{if .State.Health}}{{.State.Health.Status}}{{end}} started={{.State.StartedAt}} restarts={{.RestartCount}} oom={{.State.OOMKilled}}' 2>&1 | cut -c1-140
done
docker exec finsim-postgres psql -U finsim -d finsim -AtF ' ' -c "SELECT 'db connections', count(*), 'max', current_setting('max_connections') FROM pg_stat_activity;" 2>&1 | tail -1
docker exec finsim-postgres psql -U finsim -d finsim -AtF ' ' -c "SELECT 'db size', pg_size_pretty(pg_database_size('finsim'));" 2>&1 | tail -1

echo; echo "== 2. memory"
free -m
p="$(pidof dockerd | awk '{print $1}')"; [ -n "$p" ] && awk '/^VmRSS/{r=$2}/^VmSwap/{s=$2}END{print "dockerd rss " int(r/1024) "MB swap " int(s/1024) "MB"}' /proc/$p/status
for f in /sys/fs/cgroup/memory/system.slice/docker.service/memory.usage_in_bytes /sys/fs/cgroup/memory/system.slice/docker.service/memory.limit_in_bytes; do
  [ -r "$f" ] && echo "$(basename "$f") $(( $(cat "$f") / 1048576 ))MB"; done
echo "-- containers (memory, cpu)"
timeout 60 docker stats --no-stream --format '{{.Name}} {{.MemUsage}} {{.CPUPerc}}' 2>&1 | sort | mask
echo "-- biggest processes (name, rss MB)"
ps -eo comm,rss --sort=-rss | awk 'NR>1 && NR<=13 {printf "%s %dMB\n", $1, $2/1024}'
echo "-- kernel out-of-memory since 12-20 00:00 CST: $(journalctl _TRANSPORT=kernel --since '2026-12-19 16:00 UTC' --no-pager 2>/dev/null | grep -ciE 'out of memory|oom-kill')"
echo "-- docker engine restarts since 12-20 00:00 CST"
journalctl -u docker --since '2026-12-19 16:00 UTC' --no-pager -o short-iso 2>/dev/null | grep -E 'Started Docker|Stopping Docker|Main process exited|Failed' | cut -c1-25,26-90 | tail -10

echo; echo "== 3. disk"
df -h / | mask; df -i / | awk 'NR==2{print "inodes used " $5}'
ls -1d $ROOT/releases/* 2>/dev/null | wc -l | sed 's/^/production releases kept: /'
echo "latest production releases:"; ls -1dt --time-style=+%m-%d_%H:%M $ROOT/releases/* 2>/dev/null | head -2 | xargs -r ls -ld --time-style=+%m-%d_%H:%M | awk '{print $6, $7}'
ls -1d /opt/finsim-staging/releases/* 2>/dev/null | wc -l | sed 's/^/staging releases kept: /'

echo; echo "== 4. builds and deploys running now"
echo "build-like processes: $(ps -eo comm,args | grep -E 'buildkit|docker-buildx|compose build|next build|npm ci|deploy-release' | grep -v grep | awk '{print $1}' | sort | uniq -c | tr '\n' ' ')"
for l in /run/lock/finsim-build.lock /run/lock/finsim-images.lock $ROOT/.deploy.lock /opt/finsim-staging/.deploy.lock /run/lock/finsim-rescue.lock; do
  h="$(find /proc/[0-9]*/fd -lname "$l" 2>/dev/null | cut -d/ -f3 | sort -u | while read -r q; do cat /proc/$q/comm 2>/dev/null; done | sort | uniq -c | tr '\n' ' ')"
  echo "$l held by: ${h:-nobody}"
done
docker ps --format '{{.Names}} {{.Status}}' | grep -i staging | sed 's/^/staging container: /'

echo; echo "== 5. last night's cleanup and backup"
tail -n 25 $ROOT/cleanup.log 2>/dev/null | cut -c1-160 | mask
echo "-- latest backups"; ls -lt --time-style=+%m-%d_%H:%M $ROOT/backups 2>/dev/null | awk 'NR>1 && NR<=4 {print $6, $7}'
du -sh "$(ls -1dt $ROOT/backups/* 2>/dev/null | head -1)" 2>/dev/null
echo "-- backup log: last result line"; tail -n 2 $ROOT/backup.log 2>/dev/null | cut -c1-120 | mask

echo; echo "== 6. watchers"
echo "-- production schedule (cron)"; cat /etc/cron.d/finsim-production 2>/dev/null | grep -v '^PATH\|^SHELL' | cut -c1-160
systemctl list-timers --all --no-pager 2>/dev/null | grep -iE 'guard|finsim' | awk '{print $(NF-1), $NF}'
echo "-- health guard last 24h (message patterns)"
journalctl -u finsim-health-guard.service --since '24 hours ago' --no-pager -o cat 2>/dev/null | sed -E 's/[0-9]+/N/g' | cut -c1-110 | sort | uniq -c | sort -rn | head -8
ls -l --time-style=+%m-%d_%H:%M $ROOT/rescue-last.log $ROOT/rescue-events.log 2>&1 | awk '{print $NF, $(NF-1)}'

echo; echo "== 7. AI"
for f in $ROOT/.env; do grep -hE '^AI_[A-Z_]*PROVIDER=' "$f" 2>/dev/null | sort -u | tr '\n' ' '; echo; done
grep -hE '^[A-Z_]*_BASE_URL=' $ROOT/.env 2>/dev/null | sed -E 's#=https?://([^/]+).*#=\1#' | mask
for u in https://api.deepseek.com/v1/models https://dashscope.aliyuncs.com/compatible-mode/v1/models https://api.xiaomimimo.com/v1/models https://token-plan-cn.xiaomimimo.com/v1/models; do
  curl -sS -m 15 -o /dev/null -w "reach $(echo $u | cut -d/ -f3) -> %{http_code} connect %{time_connect}s total %{time_total}s\n" "$u" 2>&1 | tail -1 | mask
done
docker exec finsim-postgres psql -U finsim -d finsim -AF ' ' -c "
SELECT provider, model, status, count(*) AS n, round(avg(\"latencyMs\")/1000.0,1) AS avg_s, round((percentile_cont(0.9) WITHIN GROUP (ORDER BY \"latencyMs\"))/1000.0,1) AS p90_s, to_char(max(\"createdAt\") + interval '8 hours','MM-DD HH24:MI') AS last_cst
FROM \"AiRun\" WHERE \"createdAt\" > now() - interval '7 days' GROUP BY 1,2,3 ORDER BY 1,2,3;" 2>&1 | tail -25
echo "-- AI failures last 7 days by kind"
docker exec finsim-postgres psql -U finsim -d finsim -AF ' ' -c "
SELECT feature, CASE WHEN error ~* 'timeout|timed out|abort' THEN 'timeout' WHEN error ~* '429|rate|quota|insufficient|balance' THEN 'rate/quota' WHEN error ~* '401|403|auth|api key' THEN 'auth'
 WHEN error ~* 'ECONN|ENOTFOUND|fetch failed|socket|network' THEN 'network' WHEN error ~* 'json|parse|schema|zod|valid' THEN 'output-format' WHEN error IS NULL THEN 'none' ELSE 'other' END AS kind, count(*),
 to_char(max(\"createdAt\") + interval '8 hours','MM-DD HH24:MI') AS last_cst
FROM \"AiRun\" WHERE status='failed' AND \"createdAt\" > now() - interval '7 days' GROUP BY 1,2 ORDER BY 3 DESC;" 2>&1 | tail -20
echo "-- AI runs still 'running' older than 10 minutes: $(docker exec finsim-postgres psql -U finsim -d finsim -At -c "SELECT count(*) FROM \"AiRun\" WHERE status='running' AND \"createdAt\" < now() - interval '10 minutes' AND \"createdAt\" > now() - interval '7 days';" 2>&1 | tail -1)"
echo "-- background jobs not finished"
docker exec finsim-postgres psql -U finsim -d finsim -AF ' ' -c "SELECT type, status, count(*), to_char(min(\"createdAt\") + interval '8 hours','MM-DD HH24:MI') AS oldest_cst FROM \"AsyncJob\" WHERE status IN ('queued','running') GROUP BY 1,2;" 2>&1 | tail -10

echo; echo "== 8. how busy has the site been (for scale)"
docker exec finsim-postgres psql -U finsim -d finsim -AF ' ' -c "
WITH b AS (SELECT date_trunc('hour', \"createdAt\") + (floor(extract(minute FROM \"createdAt\")/10)*10) * interval '1 minute' AS t, \"userId\" FROM \"UsageEvent\" WHERE \"createdAt\" > now() - interval '60 days')
SELECT 'busiest 10 min (people, opens)', to_char(t + interval '8 hours','MM-DD HH24:MI'), count(DISTINCT \"userId\"), count(*) FROM b GROUP BY t ORDER BY 3 DESC LIMIT 3;" 2>&1 | tail -4
docker exec finsim-postgres psql -U finsim -d finsim -AF ' ' -c "
WITH b AS (SELECT date_trunc('hour', \"createdAt\") + (floor(extract(minute FROM \"createdAt\")/10)*10) * interval '1 minute' AS t, status, \"latencyMs\" FROM \"AiRun\" WHERE \"createdAt\" > now() - interval '60 days')
SELECT 'busiest 10 min of AI (runs, failed, p90 s)', to_char(t + interval '8 hours','MM-DD HH24:MI'), count(*), count(*) FILTER (WHERE status='failed'), round((percentile_cont(0.9) WITHIN GROUP (ORDER BY \"latencyMs\"))/1000.0,1) FROM b GROUP BY t ORDER BY 3 DESC LIMIT 3;" 2>&1 | tail -4
docker exec finsim-postgres psql -U finsim -d finsim -AF ' ' -c "SELECT 'last 24h people / opens / ai', (SELECT count(DISTINCT \"userId\") FROM \"UsageEvent\" WHERE \"createdAt\" > now() - interval '24 hours'), (SELECT count(*) FROM \"UsageEvent\" WHERE \"createdAt\" > now() - interval '24 hours'), (SELECT count(*) FROM \"AiRun\" WHERE \"createdAt\" > now() - interval '24 hours');" 2>&1 | tail -1

echo; echo "== 9. errors in the last 12 hours (counts only)"
echo "-- app"
timeout 120 docker logs --since 12h finsim-app 2>&1 | awk '
  /Can.t reach database|ECONNREFUSED|P1001|P1017|closed the connection/ {k="db-unreachable"}
  /Timed out fetching a new connection|P2024/ {k="db-pool-timeout"}
  /ENOSPC|No space left/ {k="no-space"}
  /AI_|APICallError|RetryError|rate limit|429|AI 调用|模型/ && !k {k="ai-related"}
  /[Ee]rror|ERR_|Unhandled|FATAL/ && !k {k="other-error"}
  k {print k; k=""}' | sort | uniq -c
echo "(app log lines in 12h: $(timeout 120 docker logs --since 12h finsim-app 2>&1 | wc -l))"
echo "-- database"
timeout 60 docker logs --since 12h finsim-postgres 2>&1 | awk '/PANIC/{print "panic"} /FATAL/{print "fatal"} / ERROR: /{print "error"} /No space left|could not write/{print "no-space"} /database system is ready/{print "restart"}' | sort | uniq -c
echo "-- proxy errors for the production site"
timeout 60 docker logs --since 12h finsim-caddy 2>&1 | grep '"host":"finsim.anlanai.cn"' | grep -oE '"(level|msg)":"[^"]{0,60}' | paste -d' ' - - | sort | uniq -c | sort -rn | head -8 | mask

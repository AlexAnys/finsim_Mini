#!/usr/bin/env bash
# Read-only follow-up (2026-12-21): AI latency, error kinds (masked), where disk went since 12-20. Changes nothing.
set -u
m() { sed -E 's/\b([0-9]{1,3}\.){3}[0-9]{1,3}\b/x.x.x.x/g; s/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/<email>/g; s/[0-9a-f]{8}-[0-9a-f-]{27}/<id>/g; s/[0-9]+/N/g'; }
q() { docker exec finsim-postgres psql -U finsim -d finsim -AF ' ' -c "$1" 2>&1 | tail -"${2:-20}"; }
echo "time $(TZ=Asia/Shanghai date '+%F %T CST')"
echo "== AI last 7 days: provider model status runs avg_s p90_s last_cst"
q "SELECT provider, model, status, count(*), round((avg(\"latencyMs\")/1000.0)::numeric,1), round(((percentile_cont(0.9) WITHIN GROUP (ORDER BY \"latencyMs\"))/1000.0)::numeric,1), to_char(max(\"createdAt\") + interval '8 hours','MM-DD HH24:MI') FROM \"AiRun\" WHERE \"createdAt\" > now() - interval '7 days' GROUP BY 1,2,3 ORDER BY 4 DESC;" 25
echo "== AI by feature last 30 days: feature runs failed p90_s"
q "SELECT feature, count(*), count(*) FILTER (WHERE status='failed'), round(((percentile_cont(0.9) WITHIN GROUP (ORDER BY \"latencyMs\"))/1000.0)::numeric,1) FROM \"AiRun\" WHERE \"createdAt\" > now() - interval '30 days' GROUP BY 1 ORDER BY 2 DESC;" 25
echo "== busiest 10 minutes of AI, last 60 days: start runs failed p90_s"
q "WITH b AS (SELECT date_trunc('hour', \"createdAt\") + (floor(extract(minute FROM \"createdAt\")/10)*10) * interval '1 minute' AS t, status, \"latencyMs\" FROM \"AiRun\" WHERE \"createdAt\" > now() - interval '60 days')
SELECT to_char(t + interval '8 hours','MM-DD HH24:MI'), count(*), count(*) FILTER (WHERE status='failed'), round(((percentile_cont(0.9) WITHIN GROUP (ORDER BY \"latencyMs\"))/1000.0)::numeric,1) FROM b GROUP BY t ORDER BY 2 DESC LIMIT 3;" 5
echo "== app error lines in 12h (numbers, ids, emails masked; first 90 chars)"
timeout 120 docker logs --since 12h finsim-app 2>&1 | grep -E '[Ee]rror|ERR_|Unhandled|FATAL' | m | cut -c1-90 | sort | uniq -c | sort -rn | head -8
echo "== database error lines in 12h (masked; first 90 chars)"
timeout 60 docker logs --since 12h finsim-postgres 2>&1 | grep -E 'ERROR:|FATAL:|PANIC:' | sed -E 's/^.*(ERROR|FATAL|PANIC):/\1:/' | m | cut -c1-90 | sort | uniq -c | sort -rn | head -5
echo "== disk: images by repository (count, newest)"
docker image ls --format '{{.Repository}} {{.Size}} {{.CreatedSince}}' 2>&1 | awk '{c[$1]++; if(!($1 in s)) s[$1]=$2" "$3" "$4" "$5} END {for (r in c) print r, c[r], "newest:", s[r]}' | sort
echo "dangling images: $(docker image ls -q -f dangling=true | wc -l)"
echo "overlay2 dirs: $(ls /var/lib/docker/overlay2 | wc -l)"
echo "buildkit dir: $(ionice -c3 nice -n19 timeout 60 du -sh /var/lib/docker/buildkit 2>/dev/null | cut -f1)"
for d in /opt/finsim/releases /opt/finsim-staging/releases /var/log/journal /opt/finsim/backups; do echo "$d $(ionice -c3 nice -n19 timeout 60 du -sh $d 2>/dev/null | cut -f1)"; done
echo "== staging builds/deploys since 12-20 05:00 UTC (release dirs created)"
find /opt/finsim-staging/releases /opt/finsim/releases -mindepth 1 -maxdepth 1 -newermt '2026-12-20 05:00 UTC' 2>/dev/null | wc -l
df -h / | awk 'NR==2{print "disk now", $5, "free", $4}'

#!/usr/bin/env bash
# Read-only (2026-12-21): is the server's own 5-minute rescue running after PR 91?
set -u
echo "time $(TZ=Asia/Shanghai date '+%F %T CST')"
curl -s -m 10 --resolve finsim.anlanai.cn:443:127.0.0.1 https://finsim.anlanai.cn/api/health/ready | grep -oE '"(ready|gitSha)":("[0-9a-f]{7}|[a-z]+)' | tr '\n' ' '; echo
grep -n 'rescue' /etc/cron.d/finsim-production | cut -c1-160
ls -l --time-style=+%H:%M:%S /opt/finsim/rescue-last.log /opt/finsim/rescue-state /opt/finsim/rescue-events.log 2>&1 | awk '{print $NF, $(NF-1)}'
echo "-- last rescue output"; sed -E 's/\b([0-9]{1,3}\.){3}[0-9]{1,3}\b/x.x.x.x/g' /opt/finsim/rescue-last.log 2>/dev/null | head -12
echo "-- state: $(cat /opt/finsim/rescue-state 2>/dev/null)"
echo "-- cron ran it: $(journalctl -u cron -u crond --since '20 min ago' --no-pager 2>/dev/null | grep -c rescue-cron) times in 20 min"
df -h / | awk 'NR==2{print "disk", $5, "free", $4}'
echo "-- containers"; docker ps --format '{{.Names}} {{.Status}}' | sort
echo "-- lab: $(curl -s -m 10 -o /dev/null -w '%{http_code}' --resolve lab.anlanai.cn:443:127.0.0.1 https://lab.anlanai.cn/)"

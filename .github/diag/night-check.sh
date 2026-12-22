#!/usr/bin/env bash
# Read-only (2026-12-23): did the 4 AM cleanup run the leftovers step from PR 93?
set -u
echo "time $(TZ=Asia/Shanghai date '+%F %T CST')"
curl -s -m 10 --resolve finsim.anlanai.cn:443:127.0.0.1 https://finsim.anlanai.cn/api/health/ready | grep -oE '"(ready|gitSha)":("[0-9a-f]{7}|[a-z]+)' | tr '\n' ' '; echo
grep -n 'docker-cleanup' /etc/cron.d/finsim-production | cut -c1-200
ls -l --time-style='+%F %H:%M' /opt/finsim/cleanup.log | awk '{print $NF, $(NF-2), $(NF-1)}'
echo "-- leftovers lines (last 12)"
grep -E 'leftovers|unused:|in use|skipped|site in use|moved back|done|refus|stop' /opt/finsim/cleanup.log 2>/dev/null | tail -12 \
  | sed -E 's/\b([0-9]{1,3}\.){3}[0-9]{1,3}\b/x.x.x.x/g; s/[0-9a-f]{64}/<id>/g' | cut -c1-220
echo "-- last 8 lines"
tail -8 /opt/finsim/cleanup.log 2>/dev/null | sed -E 's/\b([0-9]{1,3}\.){3}[0-9]{1,3}\b/x.x.x.x/g; s/[0-9a-f]{64}/<id>/g' | cut -c1-220
ls -d /var/lib/docker/.leftovers-trash 2>/dev/null && echo "trash still present" || echo "no trash folder"
df -h / | awk 'NR==2{print "disk", $5, "free", $4}'
echo "-- containers"; docker ps --format '{{.Names}} {{.Status}}' | sort
echo "-- lab: $(curl -s -m 10 -o /dev/null -w '%{http_code}' --resolve lab.anlanai.cn:443:127.0.0.1 https://lab.anlanai.cn/)"

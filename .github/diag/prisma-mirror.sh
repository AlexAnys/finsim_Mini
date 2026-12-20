#!/usr/bin/env bash
# Read-only (2026-12-20): does the production entry (Caddy + TLS) answer on the server itself?
set -u
echo "time $(date '+%F %T %Z')"
for i in 1 2 3; do
  curl -sS -m 10 -o /tmp/entry.out -w "entry via 127.0.0.1:443 -> %{http_code} %{time_total}s\n" --resolve finsim.anlanai.cn:443:127.0.0.1 https://finsim.anlanai.cn/api/health/ready 2>&1 | tail -1
  grep -oE '"ready":[a-z]+' /tmp/entry.out
done
rm -f /tmp/entry.out
curl -sS -m 10 -o /dev/null -w "app 127.0.0.1:3000 -> %{http_code}\n" http://127.0.0.1:3000/api/health/ready
docker ps --format '{{.Names}} {{.Ports}}' | grep -i caddy | sed -E 's/\b([0-9]{1,3}\.){3}[0-9]{1,3}\b/x.x.x.x/g'
docker inspect finsim-caddy -f 'network={{.HostConfig.NetworkMode}}' 2>&1

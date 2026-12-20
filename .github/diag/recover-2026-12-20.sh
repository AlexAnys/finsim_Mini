# 2026-12-20 13:0x CST: the first reset attempt rolled back, but its half-loaded new storage was kept aside and
# filled the disk again. Remove only that leftover (it holds no volumes) and the empty move folder, then check production.
set +e
disk() { df -h / | awk 'NR==2{print $5 " used, " $4 " free"}'; }
prod() { echo "finsim $(curl -s -m 5 http://127.0.0.1:3000/api/health/ready | grep -oE '"ready":[a-z]+'), db $(timeout 10 docker inspect finsim-postgres -f '{{.State.Health.Status}}'), running $(timeout 10 docker ps -q | wc -l)"; }
echo "start $(date '+%T %Z'): $(disk); $(prod)"
for f in /var/lib/docker/.reset-failed-*; do
  [ -d "$f" ] || continue
  [ -e "$f/volumes" ] && { echo "$f holds volumes; not touching it"; continue; }
  echo "removing $(basename "$f") ($(du -sm "$f" | cut -f1)MB)"; rm -rf -- "$f"
done
rmdir /var/lib/docker/.reset-old 2>/dev/null && echo "removed empty move folder"
echo "after: $(disk)"
for i in $(seq 1 12); do curl -s -m 5 http://127.0.0.1:3000/api/health/ready | grep -q '"ready":true' && timeout 10 docker inspect finsim-postgres -f '{{.State.Health.Status}}' | grep -qx healthy && break; sleep 10; done
echo "end $(date '+%T %Z'): $(disk); $(prod)"
ls /opt/docker-reset 2>/dev/null | tr '\n' ' '; echo

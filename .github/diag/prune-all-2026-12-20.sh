# 2026-12-20, approved cleanup continued: the nightly prune ran without --all, which only drops "dangling" cache.
# Nothing builds now, so drop all build cache unused for 1 hour, restarting the engine (live-restore) whenever it grows.
set +e
engine() { local p; p=$(pidof dockerd | awk '{print $1}'); awk '/^VmRSS/{r=$2}/^VmSwap/{s=$2}END{print int((r+s)/1024)}' /proc/$p/status; }
disk() { df -h / | awk 'NR==2{print $5 " used, " $4 " free"}'; }
prod() { echo "app $(curl -s -m 5 http://127.0.0.1:3000/api/health/ready | grep -oE '"ready":[a-z]+'), db $(timeout 10 docker inspect finsim-postgres -f '{{.State.Health.Status}}')"; }
echo "start $(date '+%T %Z'): disk $(disk); engine $(engine)MB; $(prod)"
flock -n /opt/finsim/.deploy.lock true && flock -n /opt/finsim-staging/.deploy.lock true || { echo "a deploy is running; stopping"; exit 0; }
exec 8>/run/lock/finsim-build.lock; flock -w 60 8 || { echo "a build is running; stopping"; exit 0; }
[ "$(timeout 30 docker info --format '{{.LiveRestoreEnabled}}' 2>/dev/null)" = true ] || { echo "live-restore off; stopping"; exit 0; }
restart_engine() {
  exec 7>/run/lock/finsim-images.lock; flock -w 120 -x 7 || { echo "a deploy holds the image lock; stopping"; exit 0; }
  local n_before n_after b=$(engine) t0=$SECONDS
  n_before=$(timeout 30 docker ps -q | wc -l)
  systemctl restart docker
  for i in $(seq 1 120); do timeout 5 docker info >/dev/null 2>&1 && break; sleep 1; done
  sleep 5; n_after=$(timeout 30 docker ps -q | wc -l)
  exec 7>&-
  echo "engine restarted in $((SECONDS-t0))s: ${b}MB -> $(engine)MB; containers running $n_before -> $n_after; $(prod)"
}
prune_round() {
  timeout 1800 docker builder prune -af --filter until=1h > /tmp/p.out 2>&1 & local pid=$! stopped=0
  while kill -0 $pid 2>/dev/null; do
    if [ "$(engine)" -gt 1200 ]; then pkill -f 'docker builder prune'; stopped=1; break; fi
    sleep 2
  done
  wait $pid 2>/dev/null
  echo "round $1: $(grep -iE 'total|error' /tmp/p.out | tail -1 | tr '\t' ' '); disk $(disk); engine $(engine)MB; stopped-for-memory=$stopped"
  : > /tmp/p.out
  return $stopped
}
restart_engine
for r in 1 2 3 4 5; do prune_round $r && break; restart_engine; done
echo "== overlay2 after: used by images/containers vs everything else"
used=$(mktemp); { docker images -q; docker ps -aq; } | sort -u | while read -r id; do docker inspect -f '{{.GraphDriver.Data.UpperDir}}:{{.GraphDriver.Data.LowerDir}}' "$id" 2>/dev/null; done | tr ':' '\n' | grep -oE 'overlay2/[^/]+' | cut -d/ -f2 | sort -u > "$used"
ionice -c3 nice -n19 timeout 1200 du -xm --max-depth=1 /var/lib/docker/overlay2 2>/dev/null | grep -v 'overlay2$' | awk -v f="$used" 'BEGIN{while((getline l < f)>0) u[l]=1} {n=$2; sub(/.*\//,"",n); if (n=="l") next; if (n in u) a+=$1; else {b+=$1; nb++}} END{printf "used %.1fG; everything else %.1fG (%d dirs)\n", a/1024, b/1024, nb}'
ionice -c3 nice -n19 find /var/lib/docker/overlay2 -mindepth 1 -maxdepth 1 -type d ! -name l -printf '%TY-%Tm %f\n' 2>/dev/null | grep -vFf "$used" | awk '{print $1}' | sort | uniq -c
rm -f "$used"
if [ "$(engine)" -gt 600 ]; then restart_engine; fi
echo "end $(date '+%T %Z'): disk $(disk); engine $(engine)MB; $(prod)"

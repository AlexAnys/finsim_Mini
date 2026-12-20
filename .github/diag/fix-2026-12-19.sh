# Approved one-off repair (card 2026-12-19): stop the staging build that filled the disk, restart the Docker
# engine with live-restore (containers keep running), clean old build cache, then check production recovers.
set +e
disk() { df -h / | awk 'NR==2{print "disk " $5 " used, " $4 " free"}'; }
rootfree() { stat -f -c '%f %S' / | awk '{print int($1*$2/1048576)}'; }
mem() { local p; p=$(pidof dockerd | awk '{print $1}'); [ -z "$p" ] && { echo "engine not running"; return; }; echo "engine $(awk '/^VmRSS/{r=$2}/^VmSwap/{s=$2}END{print int((r+s)/1024)}' /proc/$p/status)MB, available $(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo)MB"; }
prod() { echo "app $(curl -s -m 5 http://127.0.0.1:3000/api/health/ready | grep -oE '"ready":[a-z]+'), db $(timeout 10 docker inspect finsim-postgres -f '{{.State.Health.Status}}'), staging db $(timeout 10 docker inspect finsim-staging-postgres -f '{{.State.Health.Status}}')"; }
echo "start $(date '+%T %Z'): $(disk); root can still write $(rootfree)MB; $(mem); $(prod)"
flock -n /opt/finsim/.deploy.lock true || { echo "a production deploy is running; stopping nothing"; exit 0; }
echo "== 1. stop the staging build"
pids=$(pgrep -f -- '--kill-after=60 [0-9]+ docker compose .*finsim-staging.* build staging-app')
echo "staging build wrappers found: $(echo "$pids" | grep -c .)"
[ -n "$pids" ] && kill -TERM $pids
flock -w 180 /run/lock/finsim-build.lock true && echo "build lock free after stop" || { echo "build still holding the lock after 3 minutes; stopping here"; exit 0; }
flock -w 120 /opt/finsim-staging/.deploy.lock true && echo "staging deploy finished its failure handling" || echo "staging deploy still running its failure handling"
echo "after stop: $(disk); root can still write $(rootfree)MB"
if [ "$(rootfree)" -lt 1024 ]; then echo "== 1b. trim system logs to 200M to give the engine room"; journalctl --vacuum-size=200M 2>&1 | tail -1; echo "$(disk); root can write $(rootfree)MB"; fi
echo "== 2. restart the Docker engine (live-restore: containers keep running)"
[ "$(timeout 30 docker info --format '{{.LiveRestoreEnabled}}' 2>/dev/null)" = true ] || { echo "live-restore is not on; not restarting, stopping here"; exit 0; }
exec 8>/run/lock/finsim-build.lock; flock -w 60 8 || { echo "a build started meanwhile; stopping here"; exit 0; }
exec 7>/run/lock/finsim-images.lock; flock -w 60 -x 7 || { echo "a deploy started meanwhile; stopping here"; exit 0; }
snapshot() { timeout 30 docker ps -q --no-trunc | sort | while read -r id; do echo "$id $(timeout 10 docker inspect -f '{{.State.StartedAt}}' "$id")"; done; }
before=$(snapshot); n_before=$(echo "$before" | grep -c .)
echo "before: $(mem); containers running $n_before"
t0=$SECONDS; systemctl restart docker
for i in $(seq 1 120); do timeout 5 docker info >/dev/null 2>&1 && break; sleep 1; done
echo "engine answering again after $((SECONDS-t0))s"; sleep 5
after=$(snapshot); same=$(comm -12 <(echo "$before") <(echo "$after") | grep -c .)
echo "after: $(mem); kept running without restart $same of $n_before"
exec 7>&- 8>&-
echo "== 3. clean build cache unused for 24 hours and old images (watched; stops if the engine grows)"
CACHE_MAX_AGE=24h timeout 1500 bash /opt/finsim/current/scripts/ops/docker-cleanup.sh finsim-app finsim-staging-app 2>&1 | tee -a /opt/finsim/cleanup.log
echo "after cleanup: $(disk); $(mem)"
echo "== 4. does production recover (every 15s, up to 3 minutes)"
for i in $(seq 1 12); do echo "t+$((i*15))s $(prod)"; curl -s -m 5 http://127.0.0.1:3000/api/health/ready | grep -q '"ready":true' && timeout 10 docker inspect finsim-postgres -f '{{.State.Health.Status}}' | grep -qx healthy && break; sleep 15; done
echo "end $(date '+%T %Z'): $(disk); $(mem); $(prod)"

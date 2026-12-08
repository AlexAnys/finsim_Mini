#!/usr/bin/env bash
# Keeps this 4 GB host's disk from filling: removes old app images and build cache nobody used lately.
# Runs after each successful deploy and nightly. On 2026-12-07 a cache cleanup on a nearly full
# disk grew the Docker engine to 6-7 GB and the kernel killed it three times, so the cache step
# is watched and stopped as soon as the engine grows or free memory runs low. Measured on
# 2026-12-08: pruning by age (--filter until) freed 4.5 GB with the engine under 150 MB, while
# a size cap (--keep-storage) grew it past 1.2 GB within 83 s, so only the age filter is used.
# Usage: docker-cleanup.sh <image-repo>...   (e.g. finsim-app finsim-staging-app)
set -uo pipefail
KEEP_IMAGES="${KEEP_IMAGES:-3}"
CACHE_MAX_AGE="${CACHE_MAX_AGE:-48h}"
ENGINE_LIMIT_MB="${ENGINE_LIMIT_MB:-1200}"
MIN_AVAILABLE_MB="${MIN_AVAILABLE_MB:-500}"
engine_mb() { local p; p="$(pidof dockerd | awk '{print $1}')"; [[ -n "$p" ]] && awk '/^VmRSS/{r=$2}/^VmSwap/{s=$2}END{print int((r+s)/1024)}' "/proc/$p/status" 2>/dev/null || echo 0; }
available_mb() { awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo; }
too_big() { (( $(engine_mb) > ENGINE_LIMIT_MB || $(available_mb) < MIN_AVAILABLE_MB )); }
echo "$(date -u +%FT%TZ) cleanup start: disk $(df -h / | awk 'NR==2{print $5}'), engine $(engine_mb)MB"
too_big && { echo "engine $(engine_mb)MB or memory low; skipped"; exit 0; }
mkdir -p /run/lock
# Old images only while no deployment runs: a failing one rolls back to the image it replaced, which may
# be neither in use nor among the newest. deploy-release.sh holds this lock (shared) from start to finish.
exec 7>/run/lock/finsim-images.lock
if flock -w 600 7; then
  # Keep the newest images of each repo and any image a container uses.
  in_use="$(timeout 60 docker ps -a --format '{{.Image}}' | sort -u)"
  for repo in "$@"; do
    timeout 60 docker images "$repo" --format '{{.CreatedAt}}|{{.Repository}}:{{.Tag}}' | sort -r | tail -n +"$((KEEP_IMAGES + 1))" | cut -d'|' -f2 |
      while read -r ref; do
        grep -qxF "$ref" <<<"$in_use" && continue
        timeout 120 docker image rm "$ref" >/dev/null && echo "removed old image $ref"
      done
  done
  flock -u 7
else echo 'a deployment is running; kept old images'; fi
# Build cache never while an image is being built.
exec 8>/run/lock/finsim-build.lock
flock -w 1800 8 || { echo 'a build is running; skipped cache'; exit 0; }
too_big && { echo "engine $(engine_mb)MB or memory low; skipped cache"; exit 0; }
# Drop build cache unused for CACHE_MAX_AGE, watching the engine; a stopped run is retried next time.
timeout 900 docker builder prune -f --filter "until=$CACHE_MAX_AGE" >/tmp/finsim-prune.out 2>&1 &
pid=$!
while kill -0 "$pid" 2>/dev/null; do
  if too_big; then
    pkill -f 'docker builder prune' || true
    echo "stopped cache cleanup: engine $(engine_mb)MB, available $(available_mb)MB"
    break
  fi
  sleep 2
done
wait "$pid" 2>/dev/null
grep -i -E 'total|error' /tmp/finsim-prune.out | tail -1
rm -f /tmp/finsim-prune.out
echo "$(date -u +%FT%TZ) cleanup end: disk $(df -h / | awk 'NR==2{print $5}'), engine $(engine_mb)MB"
exit 0

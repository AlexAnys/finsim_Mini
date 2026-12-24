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
# Nightly only (RESTART_ENGINE_WHEN_BIG=1 in the 4 AM cron): the engine keeps about 200 MB per build and never
# gives it back, so after a busy week it stays above the limit and every cleanup is skipped while the disk
# fills (2026-12-16..19: 1.2 GB, disk 92%). With live-restore on, a restart leaves every container running
# (2026-12-10: 10/10 kept, ports answered, 940 -> 70 MB), so restart it when no deploy or build runs and
# nobody used the site for 10 minutes (same check as deploy-release.sh), then clean as usual.
QUIET_SQL="SELECT (SELECT count(*) FROM \"AiRun\" WHERE \"createdAt\" > now() - interval '10 minutes') + (SELECT count(*) FROM \"Submission\" WHERE \"updatedAt\" > now() - interval '10 minutes') + (SELECT count(*) FROM \"QuizAttempt\" WHERE \"updatedAt\" > now() - interval '10 minutes')"
restart_engine() {
  [[ "${RESTART_ENGINE_WHEN_BIG:-0}" == 1 ]] || return 1
  [[ "$(timeout 30 docker info --format '{{.LiveRestoreEnabled}}' 2>/dev/null)" == true ]] || { echo 'live-restore is off; engine not restarted'; return 1; }
  local active before t0=$SECONDS
  active="$(timeout 30 docker exec finsim-postgres psql -U finsim -d finsim -tAc "$QUIET_SQL" 2>/dev/null | tr -d '[:space:]')"
  [[ "$active" == 0 ]] || { echo "site in use or not answering (${active:-no answer}); engine not restarted"; return 1; }
  exec 7>/run/lock/finsim-images.lock 8>/run/lock/finsim-build.lock
  if ! flock -n -x 7 || ! flock -n 8; then exec 7>&- 8>&-; echo 'a deploy or build is running; engine not restarted'; return 1; fi
  before="$(engine_mb)"
  systemctl restart docker
  for _ in $(seq 1 90); do timeout 5 docker info >/dev/null 2>&1 && break; sleep 1; done
  exec 7>&- 8>&-
  echo "restarted engine after $((SECONDS - t0))s: ${before}MB -> $(engine_mb)MB"
}
echo "$(date -u +%FT%TZ) cleanup start: disk $(df -h / | awk 'NR==2{print $5}'), engine $(engine_mb)MB"
mkdir -p /run/lock
(( $(engine_mb) > ENGINE_LIMIT_MB )) && restart_engine
too_big && { echo "engine $(engine_mb)MB or memory low; skipped"; exit 0; }
# CACHE_ONLY=1 (a deploy short of room, which itself holds the image lock): skip old images.
# Old images only while no deployment runs: a failing one rolls back to the image it replaced, which may
# be neither in use nor among the newest. deploy-release.sh holds this lock (shared) from start to finish.
exec 7>/run/lock/finsim-images.lock
if [[ "${CACHE_ONLY:-0}" == 1 ]]; then echo 'cache only; kept old images'
elif flock -w 600 7; then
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
# --all: without it only "dangling" cache goes, and each build's full layers stayed (2026-12-20: 56 GB, disk full).
timeout 900 docker builder prune --all -f --filter "until=$CACHE_MAX_AGE" >/tmp/finsim-prune.out 2>&1 &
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
exec 8>&-   # docker-leftovers.sh takes the build lock itself
# Nightly only: layers no image, container or cache record uses are out of the prune's reach and piled up to
# 38 GB by 2026-12-21. Remove them when they pass LEFTOVER_MIN_MB and nobody used the site for 10 minutes;
# the engine stops for a few seconds while every container keeps running (see docker-leftovers.sh).
if [[ "${RESTART_ENGINE_WHEN_BIG:-0}" == 1 ]]; then
  leftovers="$(dirname "$0")/docker-leftovers.sh"
  active="$(timeout 30 docker exec finsim-postgres psql -U finsim -d finsim -tAc "$QUIET_SQL" 2>/dev/null | tr -d '[:space:]')"
  if [[ "$active" != 0 ]]; then echo "site in use or not answering (${active:-no answer}); leftovers only counted"; timeout 1800 bash "$leftovers" report
  else MIN_MB="${LEFTOVER_MIN_MB:-2048}" bash "$leftovers" clean; fi   # no timeout: never kill it while the engine is stopped
fi
echo "$(date -u +%FT%TZ) cleanup end: disk $(df -h / | awk 'NR==2{print $5}'), engine $(engine_mb)MB"
exit 0

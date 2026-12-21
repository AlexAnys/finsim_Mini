#!/usr/bin/env bash
# Remove Docker layers that nothing uses any more, without stopping any site (2026-12-21).
# DRY_RUN=1 (default) only lists. A real run: takes the build and image locks, stops the engine
# (live-restore keeps every container running), MOVES the candidates aside, starts the engine, checks
# images, containers and the site, and only then deletes what it moved; any failed check moves them back.
set -uo pipefail
DRY_RUN="${DRY_RUN:-1}"
D=/var/lib/docker
TRASH="$D/.leak-trash"
ENGINE_STOP="${ENGINE_STOP:-systemctl stop docker.socket docker}"
ENGINE_START="${ENGINE_START:-systemctl start docker}"
N="ionice -c3 nice -n19"
log() { echo "$(TZ=Asia/Shanghai date '+%T') $*"; }
site() { [[ -n "${SITE_CMD:-}" ]] && { bash -c "$SITE_CMD"; return; }; curl -s -m 10 --resolve finsim.anlanai.cn:443:127.0.0.1 https://finsim.anlanai.cn/api/health/ready | grep -q '"ready":true'; }
answers() { for _ in $(seq 1 120); do timeout 5 docker info >/dev/null 2>&1 && return 0; sleep 1; done; return 1; }
r=$(mktemp -d); trap 'rm -rf "$r"' EXIT
cd "$D" || exit 1
[[ ! -e "$TRASH" ]] || { log "STOP: $TRASH exists from an earlier run"; exit 1; }
log "start: $(df -h / | awk 'NR==2{print $5 " used, " $4 " free"}'), dry_run=$DRY_RUN"
if [[ "$DRY_RUN" != 1 ]]; then
  exec 6>/run/lock/finsim-rescue.lock 7>/run/lock/finsim-build.lock 8>/run/lock/finsim-images.lock
  flock -n 6 && flock -n -x 7 && flock -n -x 8 || { log "STOP: a build, deploy or rescue is running"; exit 1; }
fi
pgrep -f 'buildkit|docker-buildx|compose build|deploy-release' >/dev/null && { log "STOP: a build is running"; exit 1; }

# What is in use: every folder of every image and container (upper + all lower), container mounts, BuildKit.
{ docker images -aq; docker ps -aq; } | sort -u | while read -r id; do docker inspect -f '{{.GraphDriver.Data.UpperDir}}:{{.GraphDriver.Data.LowerDir}}' "$id"; done \
  | tr ':' '\n' | grep -oE 'overlay2/[^/]+' | cut -d/ -f2 | sed 's/-init$//' | sort -u > $r/used
[[ $(wc -l < $r/used) -gt 20 ]] || { log "STOP: could not list folders in use"; exit 1; }
awk 1 image/overlay2/layerdb/mounts/*/mount-id image/overlay2/layerdb/mounts/*/init-id 2>/dev/null | sed 's/-init$//' | sort -u > $r/mounts
$N timeout 900 sh -c 'cat buildkit/*.db buildkit/*/*.db 2>/dev/null | grep -aoE "[0-9a-z]{25,64}"' | sort -u > $r/buildkit
# Short names used by live overlay mounts (lower folders appear as l/<short>)
grep -oE '(overlay2/[^/,:]+|l/[A-Z0-9]{26})' /proc/mounts | sort -u > $r/mounted
mounted() { grep -qxF "overlay2/$1" $r/mounted && return 0; local s; s=$(cat overlay2/$1/link 2>/dev/null); [[ -n "$s" ]] && grep -qxF "l/$s" $r/mounted; }

# A. Image-store layers no image or container uses and BuildKit does not mention.
: > $r/A; skipped_bk=0
for c in image/overlay2/layerdb/sha256/*; do
  chain=$(basename "$c"); cid=$(awk 1 "$c/cache-id" 2>/dev/null)
  [[ -n "$cid" ]] || continue
  grep -qxF "$cid" $r/used && continue
  grep -qxF "$cid" $r/mounts && continue
  if grep -qxF "$cid" $r/buildkit || grep -qxF "$chain" $r/buildkit; then skipped_bk=$((skipped_bk+1)); continue; fi
  mounted "$cid" && { log "STOP: unused layer $cid is mounted"; exit 1; }
  echo "$chain $cid" >> $r/A
done
# B. overlay2 folders nothing refers to at all, older than 2 hours, not mounted.
awk 1 image/overlay2/layerdb/sha256/*/cache-id 2>/dev/null | sort -u > $r/layerdb
find overlay2 -mindepth 1 -maxdepth 1 -type d ! -name l ! -newermt '2 hours ago' -printf '%f\n' | sed 's/-init$//' | sort -u > $r/old
cat $r/used $r/mounts $r/layerdb $r/buildkit | sort -u > $r/known
comm -23 $r/old $r/known > $r/Bcand; : > $r/B
while read -r d; do mounted "$d" && { log "STOP: orphan $d is mounted"; exit 1; }; echo "$d" >> $r/B; done < $r/Bcand
size() { local n; n=$( { while read -r a b; do d=${b:-$a}; for x in overlay2/$d overlay2/$d-init; do [[ -d $x ]] && echo $x; done; done < "$1"; true; } | xargs -r $N du -smc 2>/dev/null | tail -1 | cut -f1 ); echo "${n:-0}"; }
sa=$(size $r/A); sb=$(size $r/B)
log "A: $(wc -l < $r/A) unused image-store layers, ${sa}MB (skipped because BuildKit mentions them: $skipped_bk)"
log "B: $(wc -l < $r/B) folders nothing refers to, ${sb}MB"
log "in use (kept): $(wc -l < $r/used) folders"
total=$(( ${sa:-0} + ${sb:-0} ))
(( total < 45000 )) || { log "STOP: ${total}MB is more than expected (dry run found about 39000MB)"; exit 1; }
(( $(wc -l < $r/used) >= ${MIN_USED:-60} )) || { log "STOP: too few folders in use; listing looks wrong"; exit 1; }
[[ "$DRY_RUN" == 1 ]] && { log "dry run: nothing changed"; exit 0; }

# Real run
images_before=$(docker images -aq | sort | md5sum); running_before=$(docker ps -q | sort)
site || { log "STOP: site not ready before starting"; exit 1; }
log "stopping engine (containers keep running)"
bash -c "$ENGINE_STOP"; for _ in $(seq 1 60); do pidof dockerd >/dev/null || break; sleep 1; done
pidof dockerd >/dev/null && { log "engine did not stop; starting it again"; bash -c "$ENGINE_START" 6>&- 7>&- 8>&-; exit 1; }
mkdir -p "$TRASH/overlay2" "$TRASH/layerdb"
while read -r chain cid; do mv "overlay2/$cid" "$TRASH/overlay2/" 2>/dev/null; [[ -d overlay2/$cid-init ]] && mv "overlay2/$cid-init" "$TRASH/overlay2/"; mv "image/overlay2/layerdb/sha256/$chain" "$TRASH/layerdb/"; done < $r/A
while read -r d; do mv "overlay2/$d" "$TRASH/overlay2/" 2>/dev/null; [[ -d overlay2/$d-init ]] && mv "overlay2/$d-init" "$TRASH/overlay2/"; done < $r/B
bash -c "$ENGINE_START" 6>&- 7>&- 8>&-
ok=true
if ! answers; then ok=false; log "engine does not answer"
elif [[ "$(docker images -aq | sort | md5sum)" != "$images_before" ]]; then ok=false; log "image list changed"
elif [[ "$(docker ps -q | sort)" != "$running_before" ]]; then ok=false; log "running containers changed"
elif for i in $(docker images -aq); do docker inspect -f '{{.GraphDriver.Data.UpperDir}}:{{.GraphDriver.Data.LowerDir}}' "$i" | tr ':' '\n' | while read -r p; do [[ -z "$p" || -d "$p" ]] || echo missing; done; done | grep -q missing; then ok=false; log "an image lost a folder"
elif ! { site || { sleep 10; site; }; }; then ok=false; log "site not ready"
fi
if ! $ok; then
  log "FAILED: moving everything back"
  bash -c "$ENGINE_STOP"; for _ in $(seq 1 60); do pidof dockerd >/dev/null || break; sleep 1; done
  mv "$TRASH"/overlay2/* overlay2/ 2>/dev/null; mv "$TRASH"/layerdb/* image/overlay2/layerdb/sha256/ 2>/dev/null
  bash -c "$ENGINE_START" 6>&- 7>&- 8>&-; answers; rmdir "$TRASH"/* "$TRASH" 2>/dev/null
  log "moved back; site ready: $(site && echo yes || echo NO)"; exit 1
fi
log "checks passed; engine back, $(docker ps -q | wc -l) containers running, site ready"
$N rm -rf "$TRASH"
find overlay2/l -xtype l -delete 2>/dev/null
log "done: $(df -h / | awk 'NR==2{print $5 " used, " $4 " free"}')"

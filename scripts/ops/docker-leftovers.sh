#!/usr/bin/env bash
# Finds and removes Docker layers that nothing uses any more, without stopping any site.
#
# Builds that are interrupted, an engine that dies mid-build, and images removed while the build cache still
# pointed at them leave layers in Docker's image store that no image or container uses. Docker's own cleanup
# (image/builder prune) only follows images and cache records, so it never reaches them: on 2026-12-21 they
# were 400 layers, 38 GB, on a 79 GB disk, and the 12-19 disk-full outage grew out of them.
#
# Usage: docker-leftovers.sh report        lists what is unused (changes nothing)
#        docker-leftovers.sh clean         removes it if at least MIN_MB (default 0)
# A clean takes the rescue, build and image locks (so no build, deploy or rescue runs), stops the engine
# (live-restore keeps every container running; 2026-12-21: 4 s, 10/10 containers kept), MOVES the unused
# folders aside, starts the engine, checks that the image list, the running containers, every image's
# folders and the site are as before, and only then deletes what it moved. A failed check moves it all back.
# Never touched: anything an image or container uses (all of its layers), container mounts, folders
# BuildKit's cache mentions, folders newer than 2 hours, anything mounted.
set -uo pipefail
MODE="${1:-report}"
D="${DOCKER_ROOT:-/var/lib/docker}"
LOCK_DIR="${LOCK_DIR:-/run/lock}"
MOUNTS_FILE="${MOUNTS_FILE:-/proc/mounts}"
ENGINE_STOP="${ENGINE_STOP:-systemctl stop docker.socket docker}"
ENGINE_START="${ENGINE_START:-systemctl start docker}"
SITE_CHECK="${SITE_CHECK:-curl -s -m 10 --resolve finsim.anlanai.cn:443:127.0.0.1 https://finsim.anlanai.cn/api/health/ready | grep -q '\"ready\":true'}"
MIN_MB="${MIN_MB:-0}"
MIN_USED="${MIN_USED:-40}"
TRASH="$D/.leftovers-trash"
log() { echo "$(date -u +%FT%TZ) leftovers: $*"; }
engine_up() { pidof dockerd >/dev/null; }
site() { bash -c "$SITE_CHECK"; }
# Every image still readable and all of its folders present.
images_whole() {
  local i p x
  for i in $(docker images -aq); do
    p="$(timeout 30 docker inspect -f '{{.GraphDriver.Data.UpperDir}}:{{.GraphDriver.Data.LowerDir}}' "$i")" || return 1
    for x in $(tr ':' ' ' <<<"$p"); do [[ -d "$x" ]] || return 1; done
  done
}
answers() { for _ in $(seq 1 120); do timeout 5 docker info >/dev/null 2>&1 && return 0; sleep 1; done; return 1; }
[[ "$MODE" == report || "$MODE" == clean ]] || { echo "usage: $0 report|clean" >&2; exit 2; }
r="$(mktemp -d)"; stopped=0
# Never leave the engine stopped, whatever ends this script.
on_exit() { if (( stopped )) && ! engine_up; then bash -c "$ENGINE_START" 6>&- 7>&- 8>&-; fi; rm -rf "$r"; }
trap on_exit EXIT; trap 'exit 1' TERM INT HUP
cd "$D" || exit 1
if [[ -e "$TRASH" ]]; then
  # Checked and only partly deleted last time: finish. Anything else needs a person to look.
  [[ "$MODE" == clean && -f "$TRASH/.checked" ]] || { log "stop: $TRASH is left from an earlier run; look before removing it"; exit 1; }
  ionice -c3 nice -n19 rm -rf "$TRASH"; log "finished deleting what the last run had checked"
fi
if [[ "$MODE" == clean ]]; then
  exec 6>"$LOCK_DIR/finsim-rescue.lock" 7>"$LOCK_DIR/finsim-build.lock" 8>"$LOCK_DIR/finsim-images.lock"
  flock -n 6 && flock -n -x 7 && flock -n -x 8 || { log "skipped: a build, deploy or rescue is running"; exit 0; }
fi

# In use: every folder of every image and container (upper and all lower layers).
ids="$(timeout 60 docker images -aq)" || { log "stop: could not list images"; exit 1; }
ids="$ids $(timeout 60 docker ps -aq)" || { log "stop: could not list containers"; exit 1; }
: > "$r/dirs"
for id in $(tr ' ' '\n' <<<"$ids" | sort -u); do
  timeout 30 docker inspect -f '{{.GraphDriver.Data.UpperDir}}:{{.GraphDriver.Data.LowerDir}}' "$id" >> "$r/dirs" || { log "stop: could not inspect $id"; exit 1; }
done
{ tr ':' '\n' < "$r/dirs" | grep -oE 'overlay2/[^/]+'; true; } | cut -d/ -f2 | sed 's/-init$//' | sort -u > "$r/used"
(( $(wc -l < "$r/used") >= MIN_USED )) || { log "stop: only $(wc -l < "$r/used") folders in use; the listing looks wrong"; exit 1; }
# These files end without a newline: awk 1 keeps each id on its own line (cat would glue them together).
{ awk 1 image/overlay2/layerdb/mounts/*/mount-id image/overlay2/layerdb/mounts/*/init-id 2>/dev/null; true; } | sed 's/-init$//' | grep . | sort -u > "$r/mounts"
{ grep -ahoE '[0-9a-z]{25,64}' buildkit/*.db buildkit/*/*.db 2>/dev/null; true; } | sort -u > "$r/buildkit"
# Live overlay mounts name their upper folder in full and each lower folder by its short link (l/<26 chars>).
{ grep -oE 'overlay2/l/[A-Z0-9]{26}' "$MOUNTS_FILE" | sed 's#^overlay2/##'; grep -oE 'overlay2/[^/,:]+' "$MOUNTS_FILE" | grep -vx 'overlay2/l'; true; } | sort -u > "$r/mounted"
mounted() { grep -qxF "overlay2/$1" "$r/mounted" && return 0; local s; s="$(cat "overlay2/$1/link" 2>/dev/null)"; [[ -n "$s" ]] && grep -qxF "l/$s" "$r/mounted"; }

# A. layers in the image store that no image or container uses and BuildKit does not mention
: > "$r/A"; : > "$r/layerdb"
for c in image/overlay2/layerdb/sha256/*; do
  [[ -f "$c/cache-id" ]] || continue
  chain="$(basename "$c")"; cid="$(cat "$c/cache-id")"; echo "$cid" >> "$r/layerdb"
  grep -qxF "$cid" "$r/used" && continue
  grep -qxF "$cid" "$r/mounts" && continue
  grep -qxF "$cid" "$r/buildkit" && continue
  grep -qxF "$chain" "$r/buildkit" && continue
  mounted "$cid" && { log "stop: unused layer $cid is mounted"; exit 1; }
  echo "$chain $cid" >> "$r/A"
done
# B. folders nothing refers to at all, older than 2 hours (a build may be creating newer ones)
sort -u -o "$r/layerdb" "$r/layerdb"
find overlay2 -mindepth 1 -maxdepth 1 -type d ! -name l ! -newermt '2 hours ago' -printf '%f\n' | sed 's/-init$//' | sort -u > "$r/old"
sort -u "$r/used" "$r/mounts" "$r/layerdb" "$r/buildkit" > "$r/known"
comm -23 "$r/old" "$r/known" > "$r/B"
while read -r d; do mounted "$d" && { log "stop: orphan folder $d is mounted"; exit 1; }; done < "$r/B"
folders() { while read -r a b; do for x in "overlay2/${b:-$a}" "overlay2/${b:-$a}-init"; do [[ -d "$x" ]] && echo "$x"; done; done < "$1"; true; }
mb() { local n; n="$(folders "$1" | xargs -r ionice -c3 nice -n19 du -smc 2>/dev/null | tail -1 | cut -f1)"; echo "${n:-0}"; }
sa="$(mb "$r/A")"; sb="$(mb "$r/B")"; total=$(( sa + sb ))
log "unused: $(wc -l < "$r/A") image-store layers ${sa}MB, $(wc -l < "$r/B") orphan folders ${sb}MB; in use: $(wc -l < "$r/used") folders"
[[ "$MODE" == report ]] && exit 0
(( total >= MIN_MB && total > 0 )) || { log "nothing worth a clean (${total}MB < ${MIN_MB}MB)"; exit 0; }

# Stopping the engine without live-restore would stop every container: production, staging and lab.
[[ "$(timeout 30 docker info --format '{{.LiveRestoreEnabled}}' 2>/dev/null)" == true ]] || { log "skipped: live-restore is off, so stopping the engine would stop every site"; exit 0; }
images_before="$(docker images -aq | sort | md5sum)"; running_before="$(docker ps -q | sort)"
site || { log "skipped: the site is not ready, so a check afterwards would mean nothing"; exit 0; }
t0=$SECONDS; stopped=1
bash -c "$ENGINE_STOP" 6>&- 7>&- 8>&-
for _ in $(seq 1 60); do engine_up || break; sleep 1; done
engine_up && { log "stop: the engine did not stop"; exit 1; }
mkdir -p "$TRASH/overlay2" "$TRASH/layerdb"
while read -r chain cid; do
  for x in "$cid" "$cid-init"; do [[ -d "overlay2/$x" ]] && mv "overlay2/$x" "$TRASH/overlay2/"; done
  mv "image/overlay2/layerdb/sha256/$chain" "$TRASH/layerdb/"
done < "$r/A"
while read -r d; do for x in "$d" "$d-init"; do [[ -d "overlay2/$x" ]] && mv "overlay2/$x" "$TRASH/overlay2/"; done; done < "$r/B"
bash -c "$ENGINE_START" 6>&- 7>&- 8>&-
problem=""
if ! answers; then problem="the engine does not answer"; else stopped=0; fi
if [[ -n "$problem" ]]; then :
elif [[ "$(docker images -aq | sort | md5sum)" != "$images_before" ]]; then problem="the image list changed"
elif [[ "$(docker ps -q | sort)" != "$running_before" ]]; then problem="the running containers changed"
elif ! images_whole; then problem="an image cannot be read or lost a folder"
elif ! { site || { sleep 10; site; }; }; then problem="the site is not ready"
fi
if [[ -n "$problem" ]]; then
  log "check failed ($problem); moving everything back"
  stopped=1; bash -c "$ENGINE_STOP" 6>&- 7>&- 8>&-; for _ in $(seq 1 60); do engine_up || break; sleep 1; done
  for x in "$TRASH"/overlay2/*; do [[ -e "$x" ]] && mv "$x" overlay2/; done
  for x in "$TRASH"/layerdb/*; do [[ -e "$x" ]] && mv "$x" image/overlay2/layerdb/sha256/; done
  bash -c "$ENGINE_START" 6>&- 7>&- 8>&-; answers && stopped=0; rmdir "$TRASH/overlay2" "$TRASH/layerdb" "$TRASH" 2>/dev/null
  log "moved back; site ready: $(site && echo yes || echo NO)"
  exit 1
fi
log "engine back after $((SECONDS - t0))s, $(docker ps -q | wc -l) containers running, site ready; deleting ${total}MB"
touch "$TRASH/.checked"
ionice -c3 nice -n19 rm -rf "$TRASH"
find overlay2/l -xtype l -delete 2>/dev/null
log "done: disk $(df -h "$D" | awk 'NR==2{print $5 " used, " $4 " free"}')"

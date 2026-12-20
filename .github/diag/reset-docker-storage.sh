#!/usr/bin/env bash
# Rebuild Docker's storage from scratch, keeping named volumes (databases, uploads) and the images that
# running containers use. Containers are recreated from their own compose files. Any failure after the
# storage is moved puts the old storage back. Usage: reset-docker-storage.sh  (env: DOCKER_ROOT, SAVE)
set -uo pipefail
DOCKER_ROOT="${DOCKER_ROOT:-/var/lib/docker}"
SAVE="${SAVE:-/opt/docker-reset}"
ENGINE_STOP="${ENGINE_STOP:-systemctl stop docker.socket docker}"
ENGINE_START="${ENGINE_START:-systemctl start docker}"
log() { echo "$(date '+%T') $*"; }
fail() { log "STOP before changing anything: $*"; exit 1; }
answers() { for _ in $(seq 1 120); do timeout 5 docker info >/dev/null 2>&1 && return 0; sleep 1; done; return 1; }
# Builds killed half-way leave overlay mounts behind; with every container stopped and the engine down,
# whatever is still mounted under the Docker folder is such a leftover.
unmount_leftovers() { awk -v r="$DOCKER_ROOT/" 'index($2, r) == 1 {print $2}' /proc/mounts | sort -r | while read -r m; do umount -l "$m"; done; }
engine_stop() { bash -c "$ENGINE_STOP"; for _ in $(seq 1 60); do pidof dockerd >/dev/null || return 0; sleep 1; done; return 1; }

mkdir -p "$SAVE" && chmod 700 "$SAVE"
OLD="$DOCKER_ROOT/.reset-old"   # inside the Docker folder, so moving is a rename even if that folder is its own disk
[[ ! -e "$OLD" ]] || fail "$OLD already exists"
# 1. What runs now and how to recreate it
docker ps --format '{{.Names}}' | sort > "$SAVE/running.txt"
[[ -s "$SAVE/running.txt" ]] || fail "no running containers listed"
: > "$SAVE/plan.txt"
while read -r c; do
  line="$(docker inspect "$c" -f '{{.Config.Image}}|{{index .Config.Labels "com.docker.compose.project"}}|{{index .Config.Labels "com.docker.compose.project.working_dir"}}|{{index .Config.Labels "com.docker.compose.project.config_files"}}|{{index .Config.Labels "com.docker.compose.project.environment_file"}}|{{index .Config.Labels "com.docker.compose.service"}}')"
  IFS='|' read -r image project wd files envfile service <<<"$line"
  [[ -n "$project" && -n "$service" ]] || fail "$c was not started by docker compose"
  [[ "$image" == *:* && "$image" != sha256:* ]] || fail "$c runs an untagged image"
  # A release folder named in the label may be gone; the project folder keeps a link to the current one.
  kept=""; for f in ${files//,/ }; do
    [[ -f "$f" ]] || f="$wd/$(basename "$f")"; [[ -f "$f" ]] || fail "$c: compose file $(basename "$f") is gone"; kept="$kept${kept:+,}$f"
  done; files="$kept"
  if [[ -n "$envfile" && ! -f "$envfile" ]]; then [[ -f "$wd/.env" ]] && envfile="$wd/.env" || fail "$c: env file is gone"; fi
  echo "$c|$image|$project|$wd|$files|$envfile|$service" >> "$SAVE/plan.txt"
done < "$SAVE/running.txt"
# networks not made by compose (other than the built-in ones) must be made again by hand
docker network ls --format '{{.Name}}|{{.Driver}}|{{.Labels}}' | awk -F'|' '$1 !~ /^(bridge|host|none)$/ && $3 !~ /com.docker.compose.network/' > "$SAVE/networks.txt"
log "plan: $(wc -l < "$SAVE/running.txt") containers in $(cut -d'|' -f3 "$SAVE/plan.txt" | sort -u | wc -l) compose projects; $(wc -l < "$SAVE/networks.txt") hand-made networks"
# 2. Keep the images in use
cut -d'|' -f2 "$SAVE/plan.txt" | sort -u > "$SAVE/images.txt"
IMAGES_MB=$(docker image inspect $(cat "$SAVE/images.txt") -f '{{.Size}}' | awk '{s+=$1} END {print int(s/1048576)}')
docker_images_mb() { echo "$IMAGES_MB"; }
need=$(( IMAGES_MB / 2 ))
free=$(df -Pm "$SAVE" | awk 'NR==2{print $4}')
(( free > need + 300 )) || fail "only ${free}MB free for about ${need}MB of saved images"
if [[ "${DRY_RUN:-0}" == 1 ]]; then
  log "dry run: would save $(wc -l < "$SAVE/images.txt") images (about ${need}MB compressed, ${free}MB free)"
  awk -F'|' '{print "  " $3 " / " $7 " <- " $1 " (" $2 ")"}' "$SAVE/plan.txt"
  exit 0
fi
docker save $(cat "$SAVE/images.txt") | gzip -1 > "$SAVE/images.tar.gz" && gzip -t "$SAVE/images.tar.gz" || fail "saving images failed"
log "saved $(wc -l < "$SAVE/images.txt") images: $(du -m "$SAVE/images.tar.gz" | cut -f1)MB"

# From here containers stop. Any failure puts the old storage back and restarts them.
MOVED=false
restore() {
  log "FAILED: putting the old storage back"
  timeout 5 docker info >/dev/null 2>&1 && docker stop -t 10 $(docker ps -q) >/dev/null 2>&1
  engine_stop
  if [[ "$MOVED" == true ]]; then
    unmount_leftovers
    failed="$DOCKER_ROOT/.reset-failed-$(date +%s)"; mkdir "$failed"
    for e in "$DOCKER_ROOT"/*; do [[ "$(basename "$e")" == volumes ]] || mv "$e" "$failed/"; done
    for e in "$OLD"/*; do mv "$e" "$DOCKER_ROOT/"; done
    rmdir "$OLD"; rm -rf -- "$failed"   # the half-built new storage; volumes never left their place
  fi
  bash -c "$ENGINE_START"; answers
  docker start $(cat "$SAVE/running.txt") >/dev/null
  log "restored; running: $(docker ps -q | wc -l)"
  exit 1
}
t0=$SECONDS
log "stopping $(wc -l < "$SAVE/running.txt") containers"
docker stop -t 30 $(cat "$SAVE/running.txt") >/dev/null || restore
engine_stop || restore
unmount_leftovers
mkdir "$OLD" && MOVED=true || restore
for e in "$DOCKER_ROOT"/*; do [[ "$(basename "$e")" == volumes ]] || mv "$e" "$OLD/" || restore; done
# Room for the images: drop from the old storage what a rollback does not need (build cache and layers
# no image or container uses); everything a rollback restarts stays.
keep=$(mktemp)
awk 1 "$OLD"/image/overlay2/layerdb/sha256/*/cache-id "$OLD"/image/overlay2/layerdb/mounts/*/mount-id "$OLD"/image/overlay2/layerdb/mounts/*/init-id 2>/dev/null | sed 's/-init$//' | sort -u > "$keep"
[[ -s "$keep" ]] || { log "could not read the old layer list"; restore; }
dropped=0
for d in "$OLD"/overlay2/*; do
  b=$(basename "$d"); [[ "$b" == l ]] && continue
  grep -qxF "${b%-init}" "$keep" || { rm -rf -- "$d"; dropped=$((dropped + 1)); }
done
rm -rf -- "$OLD/buildkit"; rm -f "$keep"
need=$(( $(docker_images_mb) + 1024 )); free=$(df -Pm "$DOCKER_ROOT" | awk 'NR==2{print $4}')
log "dropped $dropped build leftovers and the build cache; ${free}MB free, need ${need}MB to load"
(( free > need )) || { log "not enough room to load the images"; restore; }
[[ "${RESET_TEST_FAIL:-}" == after-drop ]] && { log "rehearsal: failing on purpose"; restore; }
bash -c "$ENGINE_START"; answers || restore
log "fresh engine up; loading images"
gunzip -c "$SAVE/images.tar.gz" | docker load -q >/dev/null || restore
while IFS='|' read -r name driver labels; do docker network create -d "$driver" "$name" >/dev/null || restore; done < "$SAVE/networks.txt"
for project in $(cut -d'|' -f3 "$SAVE/plan.txt" | sort -u); do
  IFS='|' read -r _ _ _ wd files envfile _ < <(grep -m1 "^[^|]*|[^|]*|$project|" "$SAVE/plan.txt")
  args=(-p "$project" --project-directory "$wd"); for f in ${files//,/ }; do args+=(-f "$f"); done
  [[ -n "$envfile" ]] && args+=(--env-file "$envfile")
  services=$(awk -F'|' -v p="$project" '$3==p{print $7}' "$SAVE/plan.txt" | sort -u)
  docker compose "${args[@]}" up -d --no-build --no-deps $services >/dev/null 2>&1 || { log "compose up failed for $project"; restore; }
done
for _ in $(seq 1 60); do
  missing=$(comm -23 "$SAVE/running.txt" <(docker ps --format '{{.Names}}' | sort) | wc -l)
  starting=$(docker ps --filter health=starting -q | wc -l)
  (( missing == 0 && starting == 0 )) && break; sleep 3
done
(( missing == 0 )) || restore
log "all $(wc -l < "$SAVE/running.txt") containers back after $((SECONDS - t0))s; unhealthy: $(docker ps --filter health=unhealthy --format '{{.Names}}' | tr '\n' ' ')"
ionice -c3 nice -n19 rm -rf "$OLD" && rm -f "$SAVE/images.tar.gz"
log "old storage removed; $(df -h "$DOCKER_ROOT" | awk 'NR==2{print $5 " used, " $4 " free"}')"

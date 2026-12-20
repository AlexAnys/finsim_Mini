# 2026-12-20: what fills the disk (read-only part), then the approved cache cleanup for builds older than 1 hour.
set +e
N="ionice -c3 nice -n19"
mb() { awk '{printf "%.1fG %s\n", $1/1024, $2}'; }
engine() { local p; p=$(pidof dockerd | awk '{print $1}'); awk '/^VmRSS/{r=$2}/^VmSwap/{s=$2}END{print int((r+s)/1024)}' /proc/$p/status; }
watched() { # run a docker command in the background, stop it if the engine grows past 1000 MB
  "$@" > /tmp/w.out 2>&1 & local pid=$!
  while kill -0 $pid 2>/dev/null; do [ "$(engine)" -gt 1000 ] && { kill $pid; echo "(stopped: engine $(engine)MB)"; break; }; sleep 2; done
  wait $pid 2>/dev/null; cat /tmp/w.out; : > /tmp/w.out; }
cachesize() { echo "build cache as Docker counts it:"; watched timeout 300 docker buildx du | grep -E "^(Reclaimable|Total)" ; echo "(engine $(engine)MB)"; }
echo "== disk"; df -h / | tail -1
echo "== top-level folders"; $N timeout 900 du -xm --max-depth=1 / 2>/dev/null | sort -rn | head -8 | mb
echo "== inside /var/lib/docker"; $N timeout 900 du -xm --max-depth=1 /var/lib/docker 2>/dev/null | sort -rn | head -6 | mb
echo "== inside /opt"; $N timeout 600 du -xm --max-depth=2 /opt 2>/dev/null | sort -rn | head -14 | mb
echo "== big files outside Docker (>300MB)"; $N timeout 600 find / -xdev -path /var/lib/docker -prune -o -type f -size +300M -printf '%s %p\n' 2>/dev/null | sort -rn | head -8 | awk '{printf "%.1fG %s\n", $1/1073741824, $2}'
echo "== release folders kept"; for r in /opt/finsim /opt/finsim-staging; do echo "$r: $(ls -1 $r/releases 2>/dev/null | wc -l) releases, $(du -sm $r/releases 2>/dev/null | cut -f1)MB"; done
echo "== container logs (largest)"; for c in $(docker ps -aq); do f=$(docker inspect -f '{{.LogPath}}' $c); n=$(docker inspect -f '{{.Name}}' $c); [ -f "$f" ] && echo "$(du -m "$f" | cut -f1) $n"; done | sort -rn | head -5 | mb
echo "== named volumes"; for v in $(docker volume ls -q); do echo "$(du -sm /var/lib/docker/volumes/$v/_data 2>/dev/null | cut -f1) $v"; done | sort -rn | head -8 | mb
echo "== images"; docker images --format '{{.Repository}}:{{.Tag}} {{.Size}}' | sed -E 's/:([0-9a-f]{7})[0-9a-f]{33}/:\1/' ; echo "dangling images: $(docker images -qf dangling=true | wc -l)"
echo "== overlay2: used by images/containers vs everything else"
used=$(mktemp); { docker images -q; docker ps -aq; } | sort -u | while read -r id; do docker inspect -f '{{.GraphDriver.Data.UpperDir}}:{{.GraphDriver.Data.LowerDir}}' "$id" 2>/dev/null; done | tr ':' '\n' | grep -oE 'overlay2/[^/]+' | cut -d/ -f2 | sort -u > "$used"
$N timeout 1200 du -xm --max-depth=1 /var/lib/docker/overlay2 2>/dev/null | grep -v 'overlay2$' | awk -v f="$used" 'BEGIN{while((getline l < f)>0) u[l]=1} {n=$2; sub(/.*\//,"",n); if (n=="l") next; if (n in u) {a+=$1; na++} else {b+=$1; nb++}} END{printf "used by images/containers: %.1fG (%d dirs); everything else (build cache or leftovers): %.1fG (%d dirs)\n", a/1024, na, b/1024, nb}'
echo "== age of the 'everything else' dirs"; $N find /var/lib/docker/overlay2 -mindepth 1 -maxdepth 1 -type d ! -name l -printf '%TY-%Tm-%Td %f\n' 2>/dev/null | grep -vFf "$used" | awk '{print $1}' | sort | uniq -c | tail -20
cachesize
echo "== cleanup: build cache unused for 1 hour (no build has run since 23:16 yesterday)"
CACHE_MAX_AGE=1h timeout 1500 bash /opt/finsim/current/scripts/ops/docker-cleanup.sh finsim-app finsim-staging-app 2>&1 | tee -a /opt/finsim/cleanup.log
echo "== after"; df -h / | tail -1; cachesize
$N timeout 1200 du -xm --max-depth=1 /var/lib/docker/overlay2 2>/dev/null | grep -v 'overlay2$' | awk -v f="$used" 'BEGIN{while((getline l < f)>0) u[l]=1} {n=$2; sub(/.*\//,"",n); if (n=="l") next; if (n in u) a+=$1; else {b+=$1; nb++}} END{printf "overlay2 now: used %.1fG; everything else %.1fG (%d dirs)\n", a/1024, b/1024, nb}'
echo "== production"; curl -s -m 5 http://127.0.0.1:3000/api/health/ready | grep -oE '"ready":[a-z]+'; docker inspect finsim-postgres -f 'db {{.State.Health.Status}}'
rm -f "$used"

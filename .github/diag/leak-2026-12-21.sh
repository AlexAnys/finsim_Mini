#!/usr/bin/env bash
# 2026-12-21, read-only: where did the disk go since 12-20 05:00 UTC, and what nothing uses any more. Deletes nothing.
set +e
N="ionice -c3 nice -n19"
SINCE='2026-12-20 05:00 UTC'
echo "time $(TZ=Asia/Shanghai date '+%F %T CST')"; df -h / | tail -1
cd /var/lib/docker || exit 0
r=$(mktemp -d)
# overlay2 folders the current images and containers actually use
{ docker images -aq; docker ps -aq; } | sort -u | while read -r id; do docker inspect -f '{{.GraphDriver.Data.UpperDir}}:{{.GraphDriver.Data.LowerDir}}' "$id" 2>/dev/null; done | tr ':' '\n' | grep -oE 'overlay2/[^/]+' | cut -d/ -f2 | sed 's/-init$//' | sort -u > $r/used
awk 1 image/overlay2/layerdb/sha256/*/cache-id 2>/dev/null | sort -u > $r/layerdb
awk 1 image/overlay2/layerdb/mounts/*/mount-id image/overlay2/layerdb/mounts/*/init-id 2>/dev/null | sed 's/-init$//' | sort -u > $r/mounts
$N timeout 900 sh -c 'cat buildkit/*.db buildkit/*/*.db 2>/dev/null | grep -aoE "[0-9a-z]{25,64}"' | sort -u > $r/buildkit
echo "image-store layers $(wc -l < $r/layerdb), used by images/containers $(wc -l < $r/used), container mounts $(wc -l < $r/mounts), BuildKit ids $(wc -l < $r/buildkit)"
$N find overlay2 -mindepth 1 -maxdepth 1 -type d ! -name l -newermt "$SINCE" -printf '%f\n' | sort > $r/new
$N timeout 1500 du -xm --max-depth=1 overlay2 2>/dev/null | grep -v 'overlay2$' | sed 's#overlay2/##' > $r/sizes
awk -v U=$r/used -v L=$r/layerdb -v M=$r/mounts -v B=$r/buildkit -v W=$r/new '
  BEGIN { while ((getline l < U) > 0) u[l]=1; while ((getline l < L) > 0) img[l]=1; while ((getline l < M) > 0) mnt[l]=1; while ((getline l < B) > 0) bk[l]=1; while ((getline l < W) > 0) nw[l]=1 }
  $2 == "l" { next }
  { id=$2; b=id; sub(/-init$/, "", b)
    if (b in u) c="1 used by images/containers"; else if (b in mnt) c="2 other container mount"; else if (id in img) c="3 image-store layer no image uses"; else if (id in bk || b in bk) c="4 BuildKit cache"; else c="5 nothing refers to it"
    s[c]+=$1; n[c]++; if (id in nw) { sn[c]+=$1; nn[c]++ } }
  END { printf "%-34s %8s %6s | %s\n", "kind", "size", "dirs", "made since 12-20 05:00 UTC"; for (c in s) printf "%-34s %7.1fG %6d | %6.1fG %5d dirs\n", c, s[c]/1024, n[c], sn[c]/1024, nn[c] }' $r/sizes | sort
echo "buildkit folder: $($N du -sh buildkit 2>/dev/null | cut -f1)   containers folder: $($N du -sh containers 2>/dev/null | cut -f1)   volumes: $($N du -sh volumes 2>/dev/null | cut -f1)"
echo "== unused image-store layers and orphans made since 12-20, by hour (UTC)"
awk -v U=$r/used -v M=$r/mounts 'BEGIN{while((getline l<U)>0)k[l]=1;while((getline l<M)>0)k[l]=1} $2!="l"{b=$2;sub(/-init$/,"",b); if(!(b in k)) print $2, $1}' $r/sizes > $r/unused
while read -r d m; do grep -qx "$d" $r/new && echo "$(stat -c '%y' overlay2/$d | cut -c1-13) $m"; done < $r/unused | awk '{s[$1" "$2]+=$3} END {for (h in s) printf "%s:00 %.1fG\n", h, s[h]/1024}' | sort | tail -30
echo "== builds since 12-20 05:00 UTC (release folders)"; for x in /opt/finsim /opt/finsim-staging; do echo "$x $(find $x/releases -mindepth 1 -maxdepth 1 -newermt "$SINCE" | wc -l)"; done
echo "== unused-but-not-mounted check"; n=0; while read -r d m; do grep -q "overlay2/$d/" /proc/mounts && n=$((n+1)); done < $r/unused; echo "unused dirs that are mounted right now: $n"
rm -rf "$r"

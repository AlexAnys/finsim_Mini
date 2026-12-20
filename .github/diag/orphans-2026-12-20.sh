# 2026-12-20, read-only: which overlay2 folders nothing references any more. Deletes nothing.
set +e
N="ionice -c3 nice -n19"
cd /var/lib/docker || exit 0
refs=$(mktemp -d)
# 1. layers the image store knows (all images, also untagged) and container mounts
cat image/overlay2/layerdb/sha256/*/cache-id 2>/dev/null | tr -s ' \n' '\n' | sort -u > $refs/layerdb
cat image/overlay2/layerdb/mounts/*/mount-id image/overlay2/layerdb/mounts/*/init-id 2>/dev/null | tr -s ' \n' '\n' | sort -u > $refs/mounts
# 2. everything BuildKit's databases mention (ids are 25-64 char tokens)
$N timeout 900 sh -c 'cat buildkit/*.db buildkit/*/*.db 2>/dev/null | grep -aoE "[0-9a-z]{25,64}"' | sort -u > $refs/buildkit
echo "known layers: image store $(wc -l < $refs/layerdb), container mounts $(wc -l < $refs/mounts), ids mentioned by BuildKit $(wc -l < $refs/buildkit)"
echo "buildkit metadata files:"; ls -la buildkit | awk 'NR>1{printf "%s %dMB\n", $9, $5/1048576}' | grep -v '^\. \|^\.\. '
# 3. size of every overlay2 folder, classified
$N timeout 1500 du -xm --max-depth=1 overlay2 2>/dev/null | grep -v 'overlay2$' | sed 's#overlay2/##' > $refs/sizes
awk -v L=$refs/layerdb -v M=$refs/mounts -v B=$refs/buildkit '
  BEGIN { while ((getline l < L) > 0) img[l]=1; while ((getline l < M) > 0) mnt[l]=1; while ((getline l < B) > 0) bk[l]=1 }
  $2 == "l" { next }
  { id=$2; base=id; sub(/-init$/, "", base)
    if (id in img) c="image layer"; else if (id in mnt || base in mnt) c="container"; else if (id in bk || base in bk) c="buildkit cache"; else c="nothing refers to it"
    s[c]+=$1; n[c]++ }
  END { for (c in s) printf "%-22s %6.1fG  %4d folders\n", c, s[c]/1024, n[c] }' $refs/sizes | sort -k2 -rn
echo "== folders nothing refers to, by last change month"
awk -v L=$refs/layerdb -v M=$refs/mounts -v B=$refs/buildkit 'BEGIN{while((getline l<L)>0)k[l]=1;while((getline l<M)>0)k[l]=1;while((getline l<B)>0)k[l]=1} $2!="l"{b=$2;sub(/-init$/,"",b); if(!($2 in k)&&!(b in k)) print $2}' $refs/sizes > $refs/orphans
while read -r d; do stat -c '%y' overlay2/$d | cut -c1-7; done < $refs/orphans | sort | uniq -c
echo "== mounted right now? (an orphan must never be mounted)"; n=0; while read -r d; do grep -q "overlay2/$d/" /proc/mounts && n=$((n+1)); done < $refs/orphans; echo "orphans mounted: $n"
echo "== quick wins outside Docker"
for r in /opt/finsim /opt/finsim-staging; do cur=$(basename "$(readlink $r/current)"); echo "$r: $(ls -1 $r/releases | wc -l) release folders, current $(echo $cur | cut -c1-7); older than the newest 5: $(ls -1t $r/releases | tail -n +6 | while read x; do du -sm $r/releases/$x | cut -f1; done | awk '{s+=$1}END{print s+0}')MB"; done
echo "journal: $(journalctl --disk-usage 2>/dev/null | grep -oE '[0-9.]+[MG]')"
df -h / | tail -1
rm -rf "$refs"

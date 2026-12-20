# 2026-12-20, approved by the owner on a card: remove old release copies (keep the newest 5 and the current
# one on each site) and trim system logs to 200M. Nothing else.
set +e
echo "before: $(df -h / | awk 'NR==2{print $5 " used, " $4 " free"}')"
for r in /opt/finsim /opt/finsim-staging; do
  cur=$(basename "$(readlink -f $r/current)"); n=0; mb=0
  for x in $(ls -1t $r/releases | tail -n +6); do
    [ "$x" = "$cur" ] && continue
    s=$(du -sm "$r/releases/$x" | cut -f1); rm -rf -- "$r/releases/$x" && { n=$((n+1)); mb=$((mb+s)); }
  done
  echo "$r: removed $n old release folders (${mb}MB); kept current $(echo $cur | cut -c1-7); left $(ls -1 $r/releases | wc -l)"
done
echo "system logs: $(journalctl --vacuum-size=200M 2>&1 | grep -oE 'freed [0-9.]+[KMG]' | tail -1)"
echo "after: $(df -h / | awk 'NR==2{print $5 " used, " $4 " free"}')"
echo "production: $(curl -s -m 5 http://127.0.0.1:3000/api/health/ready | grep -oE '"ready":[a-z]+'), db $(timeout 10 docker inspect finsim-postgres -f '{{.State.Health.Status}}')"

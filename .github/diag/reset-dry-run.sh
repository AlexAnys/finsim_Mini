# Read-only rehearsal on the server: list what the reset would save and recreate, and check it can. Changes nothing.
set +e
d=$(mktemp -d)
DRY_RUN=1 SAVE="$d/save" bash /tmp/reset-dry.sh
echo "== compose projects: files and env files exist?"
cut -d'|' -f3,4,5,6 "$d/save/plan.txt" | sort -u | while IFS='|' read -r p wd files env; do
  ok=yes; for f in ${files//,/ }; do [ -f "$f" ] || ok="missing $(basename $f)"; done
  echo "$p: dir $wd, files ok=$ok, env ${env:+$( [ -f "$env" ] && echo present || echo MISSING )}"
done
echo "== services in each compose file that were not running (left as they are)"; docker ps -a --filter status=exited --format '{{.Names}}'
echo "== hand-made networks"; cat "$d/save/networks.txt"
echo "== guards"; systemctl is-active finsim-health-guard.timer anlan-lab-guard.timer; ls /opt/multica/.guard-off 2>/dev/null || echo "lab guard not paused"
echo "== docker root is its own disk?"; findmnt -n /var/lib/docker || echo "no (same disk as /)"
df -h / | tail -1
rm -rf "$d" /tmp/reset-dry.sh

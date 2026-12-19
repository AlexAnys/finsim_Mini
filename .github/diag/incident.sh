# Read-only look at the 2026-12-19 staging build failures. Changes nothing, takes no lock.
# Output is public: counts, states, times and container names only; IPs are masked by the caller.
T="timeout 20"
echo "== now"; date "+%F %T %Z"; uptime
echo "== disk"; df -h / | tail -1; df -i / | tail -1
echo "== memory (MB)"; free -m
p=$(pidof dockerd | awk '{print $1}')
echo "== docker engine"; [ -n "$p" ] && { ps -o lstart= -p "$p"; awk '/^VmRSS|^VmSwap/{print $1, int($2/1024) "MB"}' "/proc/$p/status"; } || echo "dockerd not running"
systemctl show docker -p ActiveState -p SubState -p MemoryCurrent -p NRestarts
echo "== engine answers?"; s=$SECONDS; $T docker info --format 'containers={{.ContainersRunning}}/{{.Containers}} live-restore={{.LiveRestoreEnabled}}' 2>&1 | tail -1; echo "(took $((SECONDS-s))s)"
echo "== containers (state, health)"
for n in finsim-app finsim-postgres finsim-caddy finsim-staging-app finsim-staging-postgres; do
  $T docker inspect "$n" -f '{{.Name}} {{.State.Status}} health={{if .State.Health}}{{.State.Health.Status}} failstreak={{.State.Health.FailingStreak}}{{else}}none{{end}} started={{.State.StartedAt}} restarts={{.RestartCount}} oom={{.State.OOMKilled}}' 2>&1 | tail -1
done
echo "== multica containers running"; $T docker ps --filter name=multica --format '{{.Names}} {{.Status}}' 2>&1 | wc -l
echo "== staging postgres last health check output (pg_isready)"
$T docker inspect finsim-staging-postgres -f '{{if .State.Health}}{{range .State.Health.Log}}{{.Start}} exit={{.ExitCode}} {{printf "%.80s" .Output}}{{println}}{{end}}{{end}}' 2>&1 | tail -3
echo "== production and staging app answer locally"
for port in 3000 3001; do printf "port %s: " "$port"; curl -s -m 10 -o /dev/null -w "http=%{http_code} %{time_total}s " "http://127.0.0.1:$port/login"; curl -s -m 10 "http://127.0.0.1:$port/api/health/ready" | grep -oE '"ready":[a-z]+|"gitSha":"[0-9a-f]{7}' | tr '\n' ' '; echo; done
echo "== database error counts, last 3 hours (no message text)"
for n in finsim-postgres finsim-staging-postgres; do
  $T docker logs --since 3h "$n" 2>&1 | awk -v n="$n" '/[Nn]o space left/{s++} /PANIC/{p++} /FATAL/{f++} /could not (write|extend|fsync)/{w++} END{printf "%s: no-space=%d panic=%d fatal=%d write-failures=%d\n", n, s, p, f, w}'
done
echo "== staging postgres: kinds of FATAL/PANIC (digits removed)"
$T docker logs --since 3h finsim-staging-postgres 2>&1 | grep -E "FATAL|PANIC" | sed -E 's/^[^A-Z]*//; s/[0-9]+/N/g' | cut -c1-110 | sort | uniq -c | sort -rn | head -6
echo "== who holds the deploy/build locks (command name, pid age)"
for l in /run/lock/finsim-build.lock /run/lock/finsim-images.lock /opt/finsim/.deploy.lock /opt/finsim-staging/.deploy.lock; do
  ino=$(stat -c %i "$l" 2>/dev/null) || { echo "$l missing"; continue; }
  holders=$(awk -v i=":$ino\$" '$6 ~ i {print $5 "/" $4 "/" $2}' /proc/locks 2>/dev/null | sort -u)
  out=""; for h in $holders; do pid=${h%%/*}; out="$out $(ps -o comm=,etimes= -p "$pid" 2>/dev/null | awk '{print $1 "(" $2 "s)"}')[${h#*/}]"; done
  echo "$l:${out:- free}"
done
echo "== deploy/build processes (kind, age in seconds; no arguments)"
ps -eo etimes=,args= | awk '
  /deploy-release\.sh/ && !/awk/ {k = ($0 ~ /finsim-staging/) ? "deploy-release staging" : "deploy-release production"; print k, $1 "s"}
  /docker-compose|docker compose|compose build/ && /build/ && !/awk/ {print "compose build", $1 "s"}
  /buildx|buildkit/ && !/awk/ {print "buildkit", $1 "s"}
  /docker-cleanup\.sh/ && !/awk/ {print "docker-cleanup", $1 "s"}
  /builder prune/ && !/awk/ {print "builder prune", $1 "s"}' | sort | uniq -c
echo "== kernel OOM today"; journalctl _TRANSPORT=kernel --since "2026-12-19 00:00" --no-pager -o short-iso 2>/dev/null | grep -iE "killed process|out of memory" | sed -E 's/^([^ ]+) .*[Kk]illed process [0-9]+ \(([^)]+)\).*/\1 killed \2/; s/^([^ ]+) .*Out of memory.*/\1 out of memory/' | tail -10; echo "(oom lines today: $(journalctl _TRANSPORT=kernel --since '2026-12-19 00:00' --no-pager 2>/dev/null | grep -ciE 'out of memory|oom-kill'))"
echo "== docker engine log since 20:00 CST: error kinds (digits/ids removed)"
journalctl -u docker --since "2026-12-19 20:00" --no-pager -o cat 2>/dev/null | grep -iE "level=(error|fatal)|panic|no space" | sed -E 's/time="[^"]*" //; s/[0-9a-f]{12,}/ID/g; s/[0-9]+/N/g' | cut -c1-140 | sort | uniq -c | sort -rn | head -10
echo "== health guard last 3 hours (unusual lines)"; journalctl -u finsim-health-guard.service --since "-3h" --no-pager -o short-iso 2>/dev/null | grep -viE "starting|started|finished|deactivated|succeeded|consumed|logs begin" | cut -c1-140 | tail -10
echo "== caddy proxy errors to production last 3 hours"
$T docker logs --since 3h finsim-caddy 2>&1 | grep -c '"host":"finsim.anlanai.cn"' 
echo "== cleanup log tail"; tail -4 /opt/finsim/cleanup.log 2>/dev/null

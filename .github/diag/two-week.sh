# Read-only two-week snapshot (2026-12-19). Changes nothing on the server.
# Output is public: counts, times and container names only; IPs are masked by the caller.
since=2026-12-10
echo "== now"; date "+%F %T %Z"; uptime
echo "== memory (MB)"; free -m
p=$(pidof dockerd | awk '{print $1}')
echo "== docker engine: started / RSS / swap"; ps -o lstart= -p "$p"; awk '/^VmRSS|^VmSwap/{print $1, int($2/1024) "MB"}' "/proc/$p/status"
echo "== docker.service limit"; systemctl show docker -p MemoryLimit -p MemoryCurrent
echo "== top processes by memory (name, RSS MB)"; ps -eo comm,rss --sort=-rss | awk 'NR>1 && NR<=13 {printf "%s %d\n", $1, $2/1024}'
echo "== kernel OOM events since $since"
journalctl _TRANSPORT=kernel --since "$since" --no-pager -o short-iso 2>/dev/null \
  | grep -iE "out of memory|oom-kill|killed process" \
  | sed -E 's/^([^ ]+) .*[Kk]illed process [0-9]+ \(([^)]+)\).*/\1 killed \2/; s/^([^ ]+) .*(Out of memory|oom-kill).*/\1 \2/' | tail -40
echo "(oom lines: $(journalctl _TRANSPORT=kernel --since "$since" --no-pager 2>/dev/null | grep -ciE 'out of memory|oom-kill'))"
echo "== journal oldest entry kept"; journalctl --no-pager -o short-iso 2>/dev/null | head -1 | cut -c1-25
echo "== docker engine start/stop since $since"
journalctl -u docker --since "$since" --no-pager -o short-iso 2>/dev/null | grep -E "Started Docker|Stopping Docker|OOM|Main process exited|Failed" | cut -c1-140 | tail -20
echo "== containers"
for n in $(docker ps -a --format '{{.Names}}'); do docker inspect "$n" -f '{{.Name}} {{.State.Status}} started={{.State.StartedAt}} restarts={{.RestartCount}} oom={{.State.OOMKilled}}'; done
echo "== finsim health guard since $since (message patterns)"
journalctl -u finsim-health-guard.service --since "$since" --no-pager -o cat 2>/dev/null | sed -E 's/[0-9]+/N/g' | cut -c1-120 | sort | uniq -c | sort -rn | head -15
echo "== finsim health guard unusual lines (time + text)"
journalctl -u finsim-health-guard.service --since "$since" --no-pager -o short-iso 2>/dev/null | grep -viE "starting|started|finished|deactivated|succeeded|consumed" | cut -c1-150 | tail -30
echo "== lab guard since $since (message patterns)"
journalctl -u anlan-lab-guard.service --since "$since" --no-pager -o cat 2>/dev/null | sed -E 's/[0-9]+/N/g' | cut -c1-120 | sort | uniq -c | sort -rn | head -10
echo "== nightly/after-deploy cleanup log (engine size over time)"
for f in /opt/finsim/cleanup.log.1 /opt/finsim/cleanup.log; do [ -f "$f" ] && grep -E "cleanup (start|end)|skipped|stopped cache" "$f"; done | tail -40
echo "== disk"; df -h / | tail -1
echo "== images per repository"; docker images --format '{{.Repository}}' | sort | uniq -c
echo "== caddy log since $since: finsim hosts by day (CST)"
timeout 240 docker logs --since "${since}T00:00:00" finsim-caddy 2>&1 | timeout 240 python3 -c '
import sys, json, collections, datetime
days = collections.defaultdict(lambda: collections.Counter())
hours = collections.defaultdict(lambda: collections.Counter())
durs = collections.defaultdict(list)
for line in sys.stdin:
    try:
        d = json.loads(line)
    except Exception:
        continue
    req = d.get("request") or {}
    host = req.get("host", "")
    if host not in ("finsim.anlanai.cn", "staging.finsim.anlanai.cn"):
        continue
    ts = d.get("ts")
    if not isinstance(ts, (int, float)):
        continue
    t = datetime.datetime.utcfromtimestamp(ts + 8 * 3600)
    day, hour = t.strftime("%m-%d"), t.strftime("%m-%d %H")
    key = "prod" if host.startswith("finsim") else "stg"
    msg = d.get("msg", "")
    status = d.get("status") or 0
    dur = d.get("duration")
    c = days[(day, key)]
    if msg == "handled request":
        c["req"] += 1
        page = req.get("method") == "GET" and not str(req.get("uri", "")).startswith("/api/")
        if page and isinstance(dur, (int, float)):
            durs[(day, key)].append(dur)
            if key == "prod" and dur > 3:
                hours[hour]["slow>3s"] += 1
        if status >= 500:
            c["5xx"] += 1
            if key == "prod":
                hours[hour]["5xx"] += 1
    else:
        err = (d.get("error") or "")
        kind = "refused" if "refused" in err else ("timeout" if "timeout" in err or "deadline" in err else msg[:40])
        c[d.get("level", "") + ":" + kind] += 1
        if key == "prod":
            hours[hour][d.get("level", "") + ":" + kind] += 1
for (day, key), c in sorted(days.items()):
    ds = sorted(durs[(day, key)])
    q = lambda p: ("%.2fs" % ds[min(len(ds) - 1, int(p * len(ds)))]) if ds else "-"
    print(day, key, "p50", q(0.5), "p95", q(0.95), "p99", q(0.99), dict(c))
print("-- production hours (CST) with most slow page loads (>3s, GET non-API), 5xx or proxy errors")
top = sorted(hours.items(), key=lambda kv: -sum(kv[1].values()))[:40]
for h, c in sorted(top):
    print(h, dict(c))
print("(hours with any anomaly: %d)" % len(hours))
' | tail -120

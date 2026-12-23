#!/usr/bin/env bash
# 先救再报 (owner's rule, 2026-12-20): when production is down, or the disk or the Docker engine is about to
# take it down, do at once only the recovery steps already proven safe, then report. It never stops production
# on purpose, deletes data or changes accounts. Steps: stop a staging image build; restart a bloated Docker
# engine (live-restore keeps every container running); clear old build cache; start or restart the production
# web app. Run by .github/workflows/production-watch.yml. Exit 0 healthy, 10 rescued, 20 needs a person.
set -uo pipefail
ROOT=/opt/finsim
DOMAIN="${DOMAIN:-finsim.anlanai.cn}"
LOW_GB="${LOW_GB:-3}"; CLEAN_GB="${CLEAN_GB:-8}"; ENGINE_LIMIT_MB="${ENGINE_LIMIT_MB:-1200}"
# A Docker engine that never answers would leave this script waiting for ever with its locks held: every later run
# said "another rescue is running", nobody was told, and deploys waited on .deploy.lock. So every docker and
# systemctl call has a time limit, and none inherits the lock descriptors (6 rescue, 7 images, 8 build, 9 deploy):
# a child that outlives this script must not keep a lock. A normal start or restart takes seconds; 120 is ample.
STEP_SECONDS="${STEP_SECONDS:-120}"
limited() { timeout --kill-after=10 "$@" </dev/null 6>&- 7>&- 8>&- 9>&-; }   # over ssh, stdin is this script itself
# step <what> <command...>: one recovery step, said plainly, also when the command never came back.
step() {
  local what="$1" rc; shift
  limited "$STEP_SECONDS" "$@" >/dev/null 2>&1; rc=$?
  if (( rc == 124 || rc == 137 )); then echo "没做成：${what}，命令 ${STEP_SECONDS} 秒没有返回（Docker 可能卡住了），放弃这一步"; else echo "做了：${what}"; fi
}
# Production down while a deploy holds its lock: reported only after this long, see below.
DEPLOY_DOWN_SECONDS="${DEPLOY_DOWN_SECONDS:-900}"; DOWN_SINCE="$ROOT/rescue-deploy-down"
free_gb() { df -Pk /var/lib/docker | awk 'NR==2{print int($4/1048576)}'; }
engine_mb() { local p; p="$(pidof dockerd | awk '{print $1}')"; [[ -n "$p" ]] && awk '/^VmRSS/{r=$2}/^VmSwap/{s=$2}END{print int((r+s)/1024)}' "/proc/$p/status" 2>/dev/null || echo 0; }
ready() { curl -s -m 5 http://127.0.0.1:3000/api/health/ready | grep -q '"ready":true'; }
db() { limited 10 docker inspect finsim-postgres -f '{{.State.Health.Status}}' 2>/dev/null || echo missing; }
state() { echo "网站$(ready && echo 正常 || echo 不可用)，数据库 $(db)，磁盘空余 $(free_gb)G，编译引擎 $(engine_mb)MB"; }
site_ok() { for _ in 1 2 3; do ready && [[ "$(db)" == healthy ]] && return 0; sleep 10; done; return 1; }
room_ok() { (( $(free_gb) >= LOW_GB && $(engine_mb) <= 2 * ENGINE_LIMIT_MB )); }
# The way in from outside: Caddy and the certificate, asked on this machine so a cross-border hiccup is not an alarm.
entry_ok() { for _ in 1 2 3; do curl -s -m 10 --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/api/health/ready" | grep -q '"ready":true' && return 0; sleep 10; done; return 1; }
NO_ENTRY="需要人处理：网站程序和数据库都正常，但经入口程序（Caddy）和证书打不开正式站，外面的人很可能都打不开。没有自动处理：入口程序同时服务其他站点。"
did=false

echo "检查 $(date -u +%FT%TZ)：$(state)"
mkdir -p /run/lock
exec 6>/run/lock/finsim-rescue.lock; flock -n 6 || { echo "另一次值守正在运行，这次不动"; exit 0; }
exec 9>"$ROOT/.deploy.lock"
if ! flock -n 9; then
  # A deploy can hold this lock for two hours (40 minutes building, 90 waiting for a quiet moment) and nothing is
  # touched meanwhile. Its switch is a short outage by design (about 10 seconds, then watched for 300 and rolled
  # back if bad), so one failed check is not news; down at every check for 15 minutes needs a person.
  if site_ok; then rm -f "$DOWN_SINCE"; echo "正式站正在更新，这次不动"; exit 0; fi
  now="$(date +%s)"; since="$(cat "$DOWN_SINCE" 2>/dev/null)"
  [[ "$since" =~ ^[0-9]+$ ]] || { since="$now"; echo "$now" > "$DOWN_SINCE"; }
  if (( now - since >= DEPLOY_DOWN_SECONDS )); then
    echo "需要人处理：正式站正在更新，网站已经连续 $(( (now - since) / 60 )) 分钟打不开。没有自动处理：更新期间值守不动手，免得和更新互相干扰；要看这次更新卡在哪一步。$(state)"; exit 20
  fi
  echo "正式站正在更新，网站暂时打不开（切换时会短暂中断），这次不动；持续 $((DEPLOY_DOWN_SECONDS / 60)) 分钟会报"; exit 0
fi
rm -f "$DOWN_SINCE"
site_up=true; site_ok || site_up=false
if $site_up && room_ok; then
  entry_ok && { echo "正常"; exit 0; }
  echo "$NO_ENTRY$(state)"; exit 20
fi
echo "开始恢复：$($site_up && echo "磁盘或编译引擎快到上限" || echo "正式站不可用")"
# 1. A staging image build is what filled the disk on 2026-12-19. A build stopped half-way leaves layers
#    Docker cannot clean, so it is stopped only when production is down or the disk is nearly full.
urgent=false; { ! $site_up || (( $(free_gb) < LOW_GB )); } && urgent=true
if $urgent; then
  pids="$(pgrep -f -- '--kill-after=60 [0-9]+ docker compose .*finsim-staging.* build staging-app')"
  if [[ -n "$pids" ]]; then kill -TERM $pids 2>/dev/null; did=true; echo "做了：停掉正在跑的试用站编译"; fi
fi
exec 8>/run/lock/finsim-build.lock
if ! flock -w 180 8; then
  $urgent && { echo "需要人处理：编译锁 3 分钟后仍被占着。$(state)"; exit 20; }
  echo "编译引擎内存偏高，但正在编译，等下次检查再处理。$(state)"; exit 0
fi
# 2. A bloated engine skips every cleanup; with live-restore a restart leaves the containers running.
if (( $(engine_mb) > ENGINE_LIMIT_MB )) && [[ "$(limited 30 docker info --format '{{.LiveRestoreEnabled}}' 2>/dev/null)" == true ]]; then
  exec 7>/run/lock/finsim-images.lock
  if flock -w 120 -x 7; then
    before="$(engine_mb)"; limited "$STEP_SECONDS" systemctl restart docker; rc=$?; did=true
    deadline=$((SECONDS + 90)); while ! limited 5 docker info >/dev/null 2>&1 && (( SECONDS < deadline )); do sleep 1; done
    if (( rc == 124 || rc == 137 )); then echo "没做成：重启编译引擎，命令 ${STEP_SECONDS} 秒没有返回，放弃这一步"
    else echo "做了：重启编译引擎（网站容器不停），内存 ${before}MB → $(engine_mb)MB"; fi
  fi
  exec 7>&-
fi
exec 8>&-
# 3. Old build cache, when the disk is short.
if (( $(free_gb) < CLEAN_GB )); then
  before="$(free_gb)"
  CACHE_MAX_AGE=1h limited 1500 bash "$ROOT/current/scripts/ops/docker-cleanup.sh" finsim-app finsim-staging-app >/dev/null 2>&1; did=true
  echo "做了：清旧编译缓存，磁盘空余 ${before}G → $(free_gb)G"
fi
# 4. The production web app.
if ! site_ok; then
  step "把没在运行的正式站容器拉起来" docker compose --project-directory "$ROOT" --env-file "$ROOT/.env" -f "$ROOT/docker-compose.yml" -p finsim up -d --no-recreate
  did=true
  if ! site_ok; then step "重启正式站网站程序" docker restart finsim-app; sleep 20; fi
fi
if site_ok && room_ok; then
  entry_ok || { echo "$NO_ENTRY$(state)"; exit 20; }
  if $did; then echo "结果：已恢复。$(state)"; exit 10; fi
  echo "正式站短暂不可用，随后自己恢复，没有动手。$(state)"; exit 0
fi
if site_ok; then echo "需要人处理：网站正常，但安全恢复做完磁盘或编译引擎仍接近上限（空余少于 ${LOW_GB}G 或引擎超过 $((2 * ENGINE_LIMIT_MB))MB）。$(state)"; exit 20; fi
echo "需要人处理：安全恢复做完仍不正常。$(state)"; exit 20

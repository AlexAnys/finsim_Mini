#!/usr/bin/env bash
# Releases one commit: production on the server, staging on a throwaway GitHub runner (rehearse-release.sh).
set -euo pipefail
umask 077
ROOT="$(cd "$1" && pwd)"
ENVIRONMENT="$2"
ARCHIVE="$3"
SHA="$4"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
[[ "$SHA" =~ ^[a-f0-9]{40}$ ]] || { echo 'full commit SHA required' >&2; exit 2; }
if [[ "$ENVIRONMENT" == production ]]; then
  PROJECT=finsim; APP=app; DB=postgres; COMPOSE=docker-compose.yml; URL=http://127.0.0.1:3000
elif [[ "$ENVIRONMENT" == staging ]]; then
  PROJECT=finsim-staging; APP=staging-app; DB=staging-postgres; COMPOSE=docker-compose.staging.yml; URL=http://127.0.0.1:3001
else exit 2; fi
[[ -f "$ROOT/.env" ]] || { echo 'runtime .env must be bootstrapped first' >&2; exit 1; }
command -v flock >/dev/null
[[ -d /etc/cron.d ]] || { echo 'host cron must be installed before deployment' >&2; exit 1; }
exec 9>"$ROOT/.deploy.lock"
flock -w 3600 9
# Until this deployment can no longer roll back, docker-cleanup.sh must not remove the image it replaces.
mkdir -p /run/lock && exec 7>/run/lock/finsim-images.lock
flock -s -w 3600 7
RELEASE="$(python3 "$SCRIPT_DIR/prepare-release.py" "$ROOT" "$ARCHIVE" "$SHA")"
CANDIDATE="$ROOT/.candidate-$SHA.env"
python3 "$SCRIPT_DIR/sync-env.py" "$ROOT/.env" "$CANDIDATE" "$ROOT" "$SHA" "$ENVIRONMENT" --policy "$RELEASE/lib/ai/text-model-policy.json"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)-$$"
HISTORY="$ROOT/deployment-history/$STAMP"
mkdir -p "$HISTORY"
chmod 700 "$ROOT/deployment-history" "$HISTORY"
cp -p "$ROOT/.env" "$HISTORY/runtime.env"
if [[ -f "$ROOT/$COMPOSE" ]]; then cp -L "$ROOT/$COMPOSE" "$HISTORY/compose.yml"; fi
OLD_CURRENT="$(readlink "$ROOT/current" 2>/dev/null || true)"
PROMOTED=false
SUCCESS=false
COMPOSE_CMD=(docker compose --project-directory "$ROOT" --env-file "$CANDIDATE" -f "$RELEASE/$COMPOSE" -p "$PROJECT")
compose() { "${COMPOSE_CMD[@]}" "$@"; }
# A failing restore or migration quotes the row it failed on, and this log is public: the full text stays in $HISTORY.
privately() {
  local log="$HISTORY/$1.log"; shift
  "$@" > "$log" 2>&1 && return
  echo "failed; the full text is on this host in $log" >&2
  grep -E '^(Migration name|Database error code): ' "$log" >&2 || true
  return 1
}
REHEARSING=false
drop_rehearsal() { compose exec -T "$DB" dropdb -U finsim --if-exists --force finsim_rehearsal; }
# The new image is checked on a side port before it replaces the live container, then watched after.
CHECK_NAME="$PROJECT-candidate"
if [[ "$ENVIRONMENT" == production ]]; then CHECK_PORT=3002; WATCH_SECONDS=300; else CHECK_PORT=3003; WATCH_SECONDS=60; fi
rollback() {
  result=$?
  [[ "$SUCCESS" == true ]] || docker logs --tail 200 "$CHECK_NAME" > "$HISTORY/candidate.log" 2>&1 || true
  docker rm -f "$CHECK_NAME" >/dev/null 2>&1 || true
  [[ "$REHEARSING" != true ]] || drop_rehearsal || true
  if [[ "$SUCCESS" != true ]]; then
    echo 'Deployment failed; preserving database/uploads and restoring prior app configuration.' >&2
    if [[ "$PROMOTED" == true ]]; then
      cp -p "$HISTORY/runtime.env" "$ROOT/.env"
      if [[ -n "$OLD_CURRENT" ]]; then
        ln -s "$OLD_CURRENT" "$HISTORY/current-restore"; mv -Tf "$HISTORY/current-restore" "$ROOT/current"
      elif [[ -L "$ROOT/current" && "$(readlink "$ROOT/current")" == "$RELEASE" ]]; then
        rm "$ROOT/current"
      fi
      if [[ -f "$HISTORY/compose.yml" ]]; then cp "$HISTORY/compose.yml" "$ROOT/.compose-rollback"; mv -Tf "$ROOT/.compose-rollback" "$ROOT/$COMPOSE"; fi
    fi
    if [[ -f "$ROOT/$COMPOSE" ]]; then
      docker compose --project-directory "$ROOT" --env-file "$ROOT/.env" -f "$ROOT/$COMPOSE" -p "$PROJECT" up -d "$APP" || true
    fi
    echo 'Database migrations are never automatically reversed. Use the saved backup for an explicit recovery decision.' >&2
  fi
  rm -f "$CANDIDATE"
  exit "$result"
}
trap rollback EXIT
compose config --quiet
# One image build at a time on this 4 GB host: a staging and a production build running
# together exhausted memory on 2026-12-05 and left the proxy container crash-looping.
mkdir -p /run/lock && exec 8>/run/lock/finsim-build.lock
flock -w 3600 8
# A build writes several GB. On 2026-12-19 back-to-back builds filled the disk and the production database
# could no longer write for hours. Short of room, clear old build cache first; still short, do not build.
MIN_FREE_GB="${MIN_FREE_GB:-8}"
free_gb() { df -Pk /var/lib/docker | awk 'NR==2{print int($4/1048576)}'; }
if (( $(free_gb) < MIN_FREE_GB )); then
  echo "only $(free_gb)GB free; clearing old build cache before building"
  flock -u 8
  # Deleting cache grows the engine, so a cleanup stops at its memory limit after about a minute with little freed
  # (12-24: disk 90% -> 89%, 91% -> 91%). Once the memory was back 9 minutes later (1215 -> 953 MB), so up to three
  # goes; one that finds the engine still too big skips itself. The site keeps running all along.
  for round in 1 2 3; do
    CACHE_ONLY=1 CACHE_MAX_AGE=6h timeout 1200 bash "$SCRIPT_DIR/docker-cleanup.sh" finsim-app finsim-staging-app || true
    if (( $(free_gb) >= MIN_FREE_GB || round == 3 )); then break; fi
    echo "still $(free_gb)GB free after cleanup $round; waiting 5 minutes for the engine, then once more"
    sleep 300
  done
  flock -w 3600 8
  if (( $(free_gb) < MIN_FREE_GB )); then
    echo "磁盘空余只有 $(free_gb)GB，少于 ${MIN_FREE_GB}GB。为保护正式站数据库，这次不编译；空间清出来后重新运行即可。" >&2
    exit 75
  fi
fi
# A stalled package download once kept a build running for hours after its workflow had given up,
# holding this lock and the deploy lock (2026-12-10). Past 40 minutes the build is cancelled and the
# deploy fails.
BUILD_TIMEOUT=2400
# A dropped download is the network, not the change (4 of the 9 failed staging builds, 2026-12-07 to 12-22): build
# once more. The layers already built are reused, and both tries together stay inside the limit.
NETWORK_ERROR='ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|TLS handshake timeout|i/o timeout|connection reset by peer|unexpected EOF'
# Not a pipe: a pipe would also wait for any helper of docker that outlives it, past the limit.
build() {
  FINSIM_BUILD_CONTEXT="$RELEASE" timeout --kill-after=60 "$1" "${COMPOSE_CMD[@]}" build "$APP" > >(exec tee "$HISTORY/build.log") 2>&1
}
BUILD_STARTED=$SECONDS
status=0
build "$BUILD_TIMEOUT" || status=$?
[[ $status -eq 0 ]] || sleep 1   # let the last lines reach the log
if [[ $status -ne 0 && $status -ne 124 && $status -ne 137 ]] && grep -qE "$NETWORK_ERROR" "$HISTORY/build.log"; then
  left=$((BUILD_TIMEOUT - 15 - (SECONDS - BUILD_STARTED)))
  if (( left > 300 )); then
    echo 'a download was cut off during the build; building once more' >&2
    sleep 15
    status=0
    build "$left" || status=$?
  fi
fi
if [[ $status -ne 0 ]]; then
  if [[ $status -eq 124 || $status -eq 137 ]]; then echo "image build ran past ${BUILD_TIMEOUT}s and was stopped" >&2; fi
  exit "$status"
fi
flock -u 8
compose up -d "$DB"
DB_READY=false
for attempt in {1..30}; do
  if compose exec -T "$DB" pg_isready -U finsim -d finsim >/dev/null 2>&1; then DB_READY=true; break; fi
  sleep 2
done
[[ "$DB_READY" == true ]] || { echo 'database did not become ready before backup' >&2; exit 1; }
# Switching restarts production for about 10 seconds and cuts off AI replies in progress, so it waits
# (up to 90 minutes) for a moment when nobody has used AI, answered or submitted for 10 minutes.
if [[ "$ENVIRONMENT" == production ]]; then
  RECENT="now() - interval '10 minutes'"
  ACTIVITY_SQL="SELECT (SELECT count(*) FROM \"AiRun\" WHERE \"createdAt\" > $RECENT) + (SELECT count(*) FROM \"Submission\" WHERE \"updatedAt\" > $RECENT) + (SELECT count(*) FROM \"QuizAttempt\" WHERE \"updatedAt\" > $RECENT)"
  for attempt in {1..90}; do
    ACTIVE="$(compose exec -T "$DB" psql -U finsim -d finsim -tAc "$ACTIVITY_SQL" 2>/dev/null | tr -d '[:space:]' || true)"
    [[ "$ACTIVE" =~ ^[0-9]+$ ]] || { echo 'activity check unavailable; switching without waiting' >&2; break; }
    [[ "$ACTIVE" == 0 ]] && break
    echo "people are using the site ($ACTIVE actions in the last 10 minutes); waiting before switching"
    sleep 60
  done
fi
# A verified full backup is required before the new code can apply migrations.
FINSIM_BACKUP_SOURCE="$RELEASE" bash "$SCRIPT_DIR/backup.sh" "$ROOT" "$ENVIRONMENT" "$CANDIDATE" > "$HISTORY/backup-path"
# Staging only holds demo data, and a migration can fail on real rows alone (a duplicate, an empty field). So it runs
# on a copy restored from the backup just made first; failing there leaves the live database as it was.
REHEARSING=true
drop_rehearsal
compose exec -T "$DB" createdb -U finsim -T template0 finsim_rehearsal
privately restore compose exec -T "$DB" pg_restore -U finsim -d finsim_rehearsal --no-owner --exit-on-error < "$(cat "$HISTORY/backup-path")/database.dump"
privately migrate-rehearsal compose run --rm --no-deps --entrypoint sh "$APP" -c \
  '[ "${DATABASE_URL##*/}" = finsim ] || exit 1; DATABASE_URL="${DATABASE_URL}_rehearsal" exec node_modules/.bin/prisma migrate deploy'
drop_rehearsal
REHEARSING=false
privately migrate compose run --rm --no-deps --entrypoint node_modules/.bin/prisma "$APP" migrate deploy
# Start the new image beside the live one; if it is not healthy, nothing is switched.
docker rm -f "$CHECK_NAME" >/dev/null 2>&1 || true
compose run -d --no-deps --name "$CHECK_NAME" -p "127.0.0.1:$CHECK_PORT:3000" "$APP" >/dev/null
python3 "$SCRIPT_DIR/live-check.py" candidate "http://127.0.0.1:$CHECK_PORT" "$SHA"
docker rm -f "$CHECK_NAME" >/dev/null
# Preserve root entry points used by the existing external health guard.
# Arm rollback before the first mutation, including partial promotion failures.
PROMOTED=true
cp -p "$CANDIDATE" "$ROOT/.env.next"; mv -f "$ROOT/.env.next" "$ROOT/.env"
ln -s "$RELEASE" "$ROOT/.current-next"; mv -Tf "$ROOT/.current-next" "$ROOT/current"
ln -s "current/$COMPOSE" "$ROOT/.compose-next"; mv -Tf "$ROOT/.compose-next" "$ROOT/$COMPOSE"
compose up -d "$APP"
compose exec -T -u root "$APP" sh -lc 'mkdir -p /data/uploads && chown -R 1001:1001 /data/uploads && chmod -R u+rwX /data/uploads'
python3 "$SCRIPT_DIR/verify-ready.py" "$URL" "$SHA"
# Repeated failures in the first minutes exit non-zero, and the trap restores the previous release.
python3 "$SCRIPT_DIR/live-check.py" watch "$URL" "$SHA" --seconds "$WATCH_SECONDS"
if [[ "$ENVIRONMENT" == production ]]; then
  python3 "$SCRIPT_DIR/update-health-guard.py"
fi
bash "$SCRIPT_DIR/install-schedule.sh" "$ROOT" "$ENVIRONMENT"
printf '%s\n' "$SHA" > "$ROOT/last-deployed-sha"
date -u +%Y-%m-%dT%H:%M:%SZ > "$ROOT/last-deployed-at"
SUCCESS=true
printf 'Deployed %s at %s; database and uploads retained.\n' "$SHA" "$ENVIRONMENT"
# Until 2026-12 a shared staging ran beside production. Keep it stopped, with its schedules; its containers and data
# stay until the owner decides. Remove this block together with that data.
if [[ "$ENVIRONMENT" == production ]]; then
  rm -f /etc/cron.d/finsim-staging /etc/logrotate.d/finsim-staging || true
  for name in finsim-staging-app finsim-staging-postgres; do
    timeout 90 docker stop -t 30 "$name" >/dev/null 2>&1 || true
    state="$(timeout 30 docker inspect -f '{{.State.Status}}' "$name" 2>/dev/null)" || state='not there, or docker did not answer'
    echo "old shared staging: $name $state"
  done
fi
# Old images and build cache filled the disk by 2026-12-07; trim them (never fails the deploy). Age is by last use, so
# the layers this build was built on stay; 48h was too slow: 47% to 91% in 34 hours, staging builds included (12-24).
flock -u 7
CACHE_MAX_AGE=6h timeout 1200 bash "$SCRIPT_DIR/docker-cleanup.sh" finsim-app finsim-staging-app || true
# Nothing deletes these two (deployment.md「业务调度、备份与恢复边界」); the log shows how fast they grow.
for kept in backups releases; do
  echo "$kept: $(ls "$ROOT/$kept" | wc -l), $(timeout 60 du -sh "$ROOT/$kept" | cut -f1)"
done || true

#!/usr/bin/env bash
# Staging, on a GitHub runner that is thrown away afterwards: the version this change starts from gets a database
# with demo data, then the change is released onto it by the same script that releases production (image, backup,
# migrations, side-port check, switch, watch). No server, no server key and no real teacher or student data.
# Usage: rehearse-release.sh database | release | log
set -euo pipefail
ROOT=/opt/finsim-staging
SHA="$(git rev-parse HEAD)"
[[ "${GITHUB_ACTIONS:-}" == true && ! -e /opt/finsim ]] || { echo 'only for a throwaway GitHub runner' >&2; exit 2; }

case "${1:-}" in
  database)
    sudo install -d -m 0700 -o "$(id -u)" "$ROOT"
    umask 077
    PASSWORD="$(openssl rand -hex 20)" AUTH="$(openssl rand -hex 32)"
    printf '%s\n' "POSTGRES_PASSWORD=$PASSWORD" "AUTH_SECRET=$AUTH" "NEXTAUTH_SECRET=$AUTH" "ADMIN_KEY=$(openssl rand -hex 20)" \
      "CRON_TOKEN=$(openssl rand -hex 20)" "NEXTAUTH_URL=${PLAYWRIGHT_BASE_URL:?}" > "$ROOT/.env"
    docker compose --project-directory "$ROOT" --env-file "$ROOT/.env" -f docker-compose.staging.yml -p finsim-staging \
      up -d --wait staging-postgres
    # Rows made by the version now on main, so this change's migrations run on a database that is in use.
    BASE="$(git merge-base origin/main HEAD)"
    git worktree add --detach "$RUNNER_TEMP/base" "$BASE"
    cd "$RUNNER_TEMP/base"
    export DATABASE_URL="postgresql://finsim:$PASSWORD@127.0.0.1:5433/finsim"
    npm ci
    npx prisma generate
    npx prisma migrate deploy
    npm run db:seed
    ;;
  release)
    # Repository variables choose the AI models, as in production; sync-env.py reads them from the environment.
    while IFS='=' read -r name value; do export "$name=$value"; done \
      < <(jq -r 'to_entries[] | select(.key | test("^AI_([A-Z_]+_)?(PROVIDER|MODEL)$")) | "\(.key)=\(.value)"' <<<"${REPOSITORY_VARIABLES:-{\}}")
    python3 scripts/ops/archive-source.py --ref HEAD --output "$RUNNER_TEMP/release.tar.gz"
    sudo -E bash scripts/ops/deploy-release.sh "$ROOT" staging "$RUNNER_TEMP/release.tar.gz" "$SHA"
    ;;
  log)
    docker logs --tail 200 finsim-staging-app
    ;;
  *) echo 'usage: rehearse-release.sh database | release | log' >&2; exit 2 ;;
esac

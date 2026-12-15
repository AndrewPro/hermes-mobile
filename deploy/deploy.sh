#!/usr/bin/env bash
# Build here, ship the static files and container config to the Docker host, then (re)start the container.
# Settings come from deploy/deploy.env (gitignored; copy deploy/deploy.env.example).
# Rollback: `docker compose --env-file hermes-mobile.env down` in DEPLOY_DIR on the host.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ -f deploy/deploy.env ]] || { echo "deploy/deploy.env missing: copy deploy/deploy.env.example and fill it in" >&2; exit 1; }
set -a; source deploy/deploy.env; set +a
: "${DEPLOY_SSH:?set DEPLOY_SSH in deploy/deploy.env}" "${DEPLOY_DIR:?set DEPLOY_DIR in deploy/deploy.env}" "${HERMES_HOST:?set HERMES_HOST in deploy/deploy.env}"

# Values docker compose substitutes into deploy/docker-compose.yml on the host.
compose_env=$(mktemp)
trap 'rm -f "$compose_env"' EXIT
{
  printf 'HERMES_HOST=%s\n' "$HERMES_HOST"
  printf 'TRAEFIK_ENTRYPOINT=%s\n' "${TRAEFIK_ENTRYPOINT:-https}"
  printf 'TRAEFIK_CERTRESOLVER=%s\n' "${TRAEFIK_CERTRESOLVER:-letsencrypt}"
  printf 'PROXY_NETWORK=%s\n' "${PROXY_NETWORK:-proxy-network}"
} > "$compose_env"

npm run check   # build + UI tests: a failing test blocks the deploy
ssh "$DEPLOY_SSH" "mkdir -p '$DEPLOY_DIR/html/m' '$DEPLOY_DIR/html/.well-known'"
rsync -a --exclude=index.html dist/ "$DEPLOY_SSH:$DEPLOY_DIR/html/m/"
rsync -a dist/index.html "$DEPLOY_SSH:$DEPLOY_DIR/html/m/"
if [[ -f android/assetlinks.json ]]; then
  rsync -a android/assetlinks.json "$DEPLOY_SSH:$DEPLOY_DIR/html/.well-known/"
else
  echo "note: android/assetlinks.json not found, skipping the Android app association"
fi
rsync -a --inplace deploy/nginx.conf deploy/docker-compose.yml "$DEPLOY_SSH:$DEPLOY_DIR/"
rsync -a --chmod=F600 "$compose_env" "$DEPLOY_SSH:$DEPLOY_DIR/hermes-mobile.env"
ssh "$DEPLOY_SSH" "cd '$DEPLOY_DIR' && chmod -R a+rX html && docker compose --env-file hermes-mobile.env up -d hermes-mobile && docker exec hermes-mobile nginx -t && docker exec hermes-mobile nginx -s reload"

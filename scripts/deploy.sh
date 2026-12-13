#!/usr/bin/env bash
# Build and ship to personal-server (user ssd, its own pm2) behind Apache on supersketchdudes.com.
# Usage: scripts/deploy.sh [name=sketch-battle] [port=3008] [base=/]
# Each name is its own pm2 process and Apache path (rules must exist for the base; see ARCHITECTURE.md).
set -euo pipefail
cd "$(dirname "$0")/.."
NAME=${1:-sketch-battle}; PORT=${2:-3008}; BASE=${3:-/}
npm run check
SKETCHBATTLE_BASE=$BASE npm run build
BUILD=$(git rev-parse --short HEAD)
ssh ssd-server "mkdir -p ~/$NAME/dist"
# a page from the previous build can still be mid-match and fetch its hashed assets (music): those stay a week
rsync -az --delete --exclude /client/assets/ dist/ ssd-server:~/$NAME/dist/
rsync -az dist/client/assets/ ssd-server:~/$NAME/dist/client/assets/
ssh ssd-server "find ~/$NAME/dist/client/assets -type f -mtime +7 -delete"
rsync -az package.json package-lock.json ssd-server:~/$NAME/
# the server reads GENERATOR_TOKEN and GENERATOR_ALERT_WEBHOOK, named FORGE_* before: each joins its old line in .env with
# its value, and the old line stays for a rolled-back build. Drop this once it has run on every site.
ssh ssd-server bash -s -- "$NAME" <<'ENV'
cd ~/"$1"
[ -f .env ] || exit 0
for old in FORGE_TOKEN FORGE_ALERT_WEBHOOK; do
  new="GENERATOR_${old#FORGE_}"
  grep -Eq "^(export )?$new=" .env && continue
  line=$(sed -nE "s/^(export )?$old=/\1$new=/p" .env | tail -n 1)
  [ -n "$line" ] || continue
  [ -z "$(tail -c 1 .env)" ] || echo >> .env
  echo "$line" >> .env
  echo "$1/.env: $new added beside $old"
done
ENV
ssh ssd-server "cd ~/$NAME && npm install --omit=dev --no-audit --no-fund >/dev/null && set -a && [ -f .env ] && . ./.env; set +a; export PORT=$PORT BUILD=$BUILD SKETCHBATTLE_BASE=$BASE && (pm2 describe $NAME >/dev/null 2>&1 && pm2 restart $NAME --update-env || pm2 start dist/server.mjs --name $NAME) && pm2 save >/dev/null"
echo "deployed: https://supersketchdudes.com$BASE"

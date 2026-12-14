#!/bin/bash
# Keeps the generator worker on exactly what the live site runs. The worker runs from its own worktree,
# ~/Projects/sketch-battle-forge-live, never the shared dev checkout (sessions switch branches there).
# Every few minutes (generator/live/sketch-generator-live-update.timer): if the site's build (GET /api/health) differs from the
# worktree's commit and no character or map job is running or queued (nor a second pass running), move the worktree there, reinstall packages if the lockfile
# changed, and restart sketch-generator. Busy: it tries again next tick.
set -euo pipefail
# all in one function: bash has read the whole of it before the checkout below rewrites this file
main() {
  LIVE="$HOME/Projects/sketch-battle-forge-live"
  SITE="${SITE:-https://supersketchdudes.com}"
  cd "$LIVE"
  build=$(curl -fsS --max-time 20 "$SITE/api/health" | python3 -c 'import json,sys; print(json.load(sys.stdin)["build"])')
  [ -n "$build" ] || { echo "no build from $SITE/api/health" >&2; exit 1; }
  here=$(git rev-parse --short=7 HEAD)
  # the worker claims no new second pass while this is here, so a backlog of them leaves a gap
  waiting="$HOME/.local/state/sketch-generator/update-waiting"
  [ "$here" = "${build:0:7}" ] && { rm -f "$waiting"; return 0; }
  git fetch -q origin
  target=$(git rev-parse --verify "$build^{commit}")
  busy=$("$LIVE/generator/live/busy.sh" sketch-battle)
  if [ "$busy" != "0" ]; then mkdir -p "$(dirname "$waiting")"; touch "$waiting"; echo "site is on $build, worker on $here, $busy character, map or second-pass job(s) in flight: next tick"; exit 0; fi
  lock_changed=$(git diff --name-only HEAD "$target" -- package-lock.json)
  git checkout -q --detach "$target"
  [ -n "$lock_changed" ] && npm ci --silent
  # sketch-forge: the unit installed before the rename, until generator/live/migrate-host.sh replaces it
  unit=sketch-generator
  systemctl --user cat "$unit.service" >/dev/null 2>&1 || unit=sketch-forge
  systemctl --user restart "$unit"
  # the sound passes' whisper server runs this checkout's code too
  if systemctl --user is-active --quiet sketch-whisper.service; then systemctl --user restart sketch-whisper.service; fi
  rm -f "$waiting"
  echo "worker moved $here -> ${build:0:7} and restarted"
}
main "$@"

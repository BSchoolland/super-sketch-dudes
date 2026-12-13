#!/bin/bash
# Keeps the forge worker on exactly what the live site runs. The worker runs from its own worktree,
# ~/Projects/sketch-battle-forge-live, never the shared dev checkout (sessions switch branches there).
# Every few minutes (forge/live/sketch-forge-live-update.timer): if the site's build (GET /api/health) differs from the
# worktree's commit and no forge or map job is running or queued (nor a second pass running), move the worktree there, reinstall packages if the lockfile
# changed, and restart sketch-forge. Busy: it tries again next tick.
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
  waiting="$HOME/.local/state/sketch-forge/update-waiting"
  [ "$here" = "${build:0:7}" ] && { rm -f "$waiting"; return 0; }
  git fetch -q origin
  target=$(git rev-parse --verify "$build^{commit}")
  # character jobs and map jobs both: a restart mid-map loses up to an hour of work. Second passes only while one runs:
  # a queued one waits for characters, so counting those could hold the worker on an old build for good
  busy=$(ssh ssd-server 'cd ~/sketch-battle/server-data && python3 -c "
import json, os
def busy(f, states):
    if not os.path.exists(f): return 0
    j=json.load(open(f)); j=j if isinstance(j,list) else list(j.values())
    return sum(1 for x in j if x[\"status\"] in states)
print(busy(\"forge-jobs.json\", (\"running\",\"queued\")) + busy(\"map-jobs.json\", (\"running\",\"queued\")) + busy(\"polish-jobs.json\", (\"running\",)))"')
  if [ "$busy" != "0" ]; then mkdir -p "$(dirname "$waiting")"; touch "$waiting"; echo "site is on $build, worker on $here, $busy character, map or second-pass job(s) in flight: next tick"; exit 0; fi
  lock_changed=$(git diff --name-only HEAD "$target" -- package-lock.json)
  git checkout -q --detach "$target"
  [ -n "$lock_changed" ] && npm ci --silent
  systemctl --user restart sketch-forge
  rm -f "$waiting"
  echo "worker moved $here -> ${build:0:7} and restarted"
}
main "$@"

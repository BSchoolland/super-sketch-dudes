#!/bin/bash
# Keeps the generator worker on exactly what the live site runs. The worker runs from its own worktree,
# ~/Projects/sketch-battle-forge-live, never the shared dev checkout (sessions switch branches there).
# Every few minutes (generator/live/sketch-generator-live-update.timer): if the site's build (GET /api/health) differs from the
# worktree's commit, move the worktree there and reload sketch-generator: a new worker takes the next jobs while the old
# one finishes its own (generator/live/run-worker.sh). New packages wait for an idle worker and a full restart.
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
  lock_changed=$(git diff --name-only HEAD "$target" -- package-lock.json)
  whisper_changed=$(git diff --name-only HEAD "$target" -- generator/whisper-server.py generator/whisper_words.py)
  if [ -n "$lock_changed" ]; then
    # new packages under node_modules: no worker may be running on the old ones, so this waits for an idle moment
    busy=$("$LIVE/generator/live/busy.sh" sketch-battle)
    if [ "$busy" != "0" ]; then mkdir -p "$(dirname "$waiting")"; touch "$waiting"; echo "site is on $build with new packages, worker on $here, $busy job(s) in flight: next tick"; exit 0; fi
    git checkout -q --detach "$target"
    npm ci --silent
    systemctl --user restart sketch-generator
    how="restarted (new packages)"
  else
    # a running job works in its own worktree, so the checkout can move under it; the worker on it hands over
    git checkout -q --detach "$target"
    systemctl --user reload sketch-generator
    how="handed over: the old worker finishes its jobs, the new one takes the next"
  fi
  # the sound passes' whisper server runs this checkout's code too; a restart fails the transcripts in flight
  if [ -n "$whisper_changed" ] && systemctl --user is-active --quiet sketch-whisper.service; then
    systemctl --user restart sketch-whisper.service
    generator/live/whisper-remote.sh >/dev/null || echo "the Cell's laptop didn't take the new Whisper server: generator/live/whisper-remote.sh" >&2
  fi
  rm -f "$waiting"
  echo "worker moved $here -> ${build:0:7}, $how"
}
main "$@"

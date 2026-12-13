#!/bin/bash
# Moves this machine's worker setup to the generator names, once, after the deploy that renamed forge to generator
# and once update.sh has moved the live worktree onto it. Safe to run again: what's done is left alone.
#   ~/.config/sketch-forge/      -> ~/.config/sketch-generator/, a symlink left at the old path (BenBot's jobs read it);
#                                   each env file gets GENERATOR_* beside its FORGE_* (the old lines stay for a rollback)
#   ~/.local/state/sketch-forge/ -> ~/.local/state/sketch-generator/
#   sketch-forge.service, sketch-forge-staging.service, sketch-forge-live-update.{service,timer}
#                                -> sketch-generator*, drop-ins carried over, enabled and started as the old ones were;
#                                   the old ones stopped, disabled and kept in ~/.config/sketch-generator/units-before-rename/
# A worker restart cuts its jobs short, so it waits until neither site has one in flight.
# Afterwards the forge/ shims (forge/worker.ts, forge/live/update.sh) can go.
# Usage: generator/live/migrate-host.sh [--dry-run]   (--dry-run prints every change and makes none)
set -euo pipefail
DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1
[ $# -gt $DRY ] && { echo "usage: $0 [--dry-run]" >&2; exit 2; }

LIVE="$HOME/Projects/sketch-battle-forge-live"
UNITS="$HOME/.config/systemd/user"
OLD_CONFIG="$HOME/.config/sketch-forge" NEW_CONFIG="$HOME/.config/sketch-generator"
OLD_STATE="$HOME/.local/state/sketch-forge" NEW_STATE="$HOME/.local/state/sketch-generator"
BACKUP="$NEW_CONFIG/units-before-rename"
# old unit, new unit, the site its worker serves (its folder on ssd-server; - for the updater)
UNIT_MAP=(
  "sketch-forge.service sketch-generator.service sketch-battle"
  "sketch-forge-staging.service sketch-generator-staging.service super-sketch-staging"
  "sketch-forge-live-update.service sketch-generator-live-update.service -"
  "sketch-forge-live-update.timer sketch-generator-live-update.timer -"
)

say() { echo "$*"; }
run() { if [ $DRY = 1 ]; then say "  would run: $*"; else "$@"; fi; }
die() { echo "migrate-host: $*" >&2; exit 1; }
# a precondition: a dry run says it isn't met and goes on
need() { if [ $DRY = 1 ]; then say "NOT READY: $*"; else die "$*"; fi; }

# The unit as it will run: its WorkingDirectory after drop-ins, %h expanded.
workdir() {
  local dir
  dir=$(cat "$UNITS/$1" "$UNITS/$1.d"/*.conf 2>/dev/null | sed -n 's/^WorkingDirectory=//p' | tail -n 1)
  echo "${dir//%h/$HOME}"
}

# An installed unit, renamed: paths into generator/, the new config folder, the new unit names.
renamed_unit() {
  sed -e 's#forge/worker\.ts#generator/worker.ts#g' -e 's#forge/live/update\.sh#generator/live/update.sh#g' \
      -e 's#forge/forge\.service#generator/generator.service#g' -e 's#\.config/sketch-forge/#.config/sketch-generator/#g' \
      -e 's#sketch-forge#sketch-generator#g' -e 's#forge worker#generator worker#g' "$1"
}

# An env file with GENERATOR_X=… after each FORGE_X=… (MAP_FORGE_X likewise) that has no new name yet;
# with -v list=1, just the names it would add.
ENV_AWK='
function key(l,   k) { k = l; sub(/=.*/, "", k); sub(/^[[:space:]]*(export[[:space:]]+)?/, "", k); return k }
function renamed(k,   n) { n = k; if (sub(/^MAP_FORGE_/, "MAP_GENERATOR_", n) || sub(/^FORGE_/, "GENERATOR_", n)) return n; return "" }
NR == FNR { if ($0 ~ /^[[:space:]]*(export[[:space:]]+)?[A-Z_][A-Z0-9_]*=/) have[key($0)] = 1; next }
!list { print }
/^[[:space:]]*(export[[:space:]]+)?[A-Z_][A-Z0-9_]*=/ {
  k = key($0); n = renamed(k)
  if (n == "" || (n in have)) next
  have[n] = 1
  if (list) { print k " -> " n; next }
  l = $0; sub(k "=", n "=", l); print l
}'

# 0. what the new units run has to be there, and no job may be in flight
[ -f "$LIVE/generator/worker.ts" ] || need "$LIVE isn't on the renamed build yet (no generator/worker.ts): wait for update.sh to move it"
for entry in "${UNIT_MAP[@]}"; do
  read -r old new site <<<"$entry"
  if [ "$site" = "-" ] || [ ! -f "$UNITS/$old" ]; then continue; fi
  dir=$(workdir "$old")
  [ -f "$dir/generator/worker.ts" ] || need "$old runs in $dir, which has no generator/worker.ts yet"
  if [ $DRY = 1 ]; then say "would check that $site has no job in flight (generator/live/busy.sh $site)"; continue; fi
  n=$("$LIVE/generator/live/busy.sh" "$site")
  [ "$n" = "0" ] || die "$site has $n job(s) in flight; run this again when it's idle"
done

# 1. the machine config
if [ -L "$OLD_CONFIG" ]; then
  [ "$(readlink "$OLD_CONFIG")" = "$NEW_CONFIG" ] || die "$OLD_CONFIG is a symlink to $(readlink "$OLD_CONFIG"), not to $NEW_CONFIG"
elif [ -d "$OLD_CONFIG" ]; then
  [ -e "$NEW_CONFIG" ] && die "$OLD_CONFIG and $NEW_CONFIG both exist: merge them by hand"
  say "move $OLD_CONFIG to $NEW_CONFIG, a symlink left at the old path"
  run mv "$OLD_CONFIG" "$NEW_CONFIG"
  run ln -s "$NEW_CONFIG" "$OLD_CONFIG"
fi
CONFIG="$NEW_CONFIG"; [ -d "$NEW_CONFIG" ] || CONFIG="$OLD_CONFIG"
for f in "$CONFIG"/env*; do
  [ -f "$f" ] || continue
  added=$(awk -v list=1 "$ENV_AWK" "$f" "$f")
  [ -n "$added" ] || continue
  say "add to $(basename "$f"), the values copied and the old lines kept:"
  printf '%s\n' "$added" | sed 's/^/  /'
  [ $DRY = 1 ] && continue
  tmp=$(mktemp "$f.XXXX")
  awk -v list=0 "$ENV_AWK" "$f" "$f" > "$tmp"
  chmod --reference="$f" "$tmp"
  mv "$tmp" "$f"
done

# 2. the machine state (codex-sheet.json, update-waiting)
if [ -d "$OLD_STATE" ] && [ ! -L "$OLD_STATE" ]; then
  say "move what's in $OLD_STATE to $NEW_STATE and remove the old folder"
  run mkdir -p "$NEW_STATE"
  for f in "$OLD_STATE"/* "$OLD_STATE"/.[!.]*; do
    [ -e "$f" ] || continue
    [ -e "$NEW_STATE/$(basename "$f")" ] && die "$(basename "$f") is in both $OLD_STATE and $NEW_STATE: keep one"
    run mv "$f" "$NEW_STATE/"
  done
  run rmdir "$OLD_STATE"
fi

# 3. the units
moved=0
for entry in "${UNIT_MAP[@]}"; do
  read -r old new _ <<<"$entry"
  if [ ! -f "$UNITS/$old" ]; then
    [ -f "$UNITS/$new" ] && say "$new: installed already"
    continue
  fi
  enabled=$(systemctl --user is-enabled "$old" 2>/dev/null || true)
  active=$(systemctl --user is-active "$old" 2>/dev/null || true)
  if [ ! -f "$UNITS/$new" ]; then
    say "install $new from $old (now $enabled, $active):"
    renamed_unit "$UNITS/$old" | diff -u --label "$old" --label "$new" "$UNITS/$old" - | sed 's/^/  /' || true
    [ $DRY = 1 ] || renamed_unit "$UNITS/$old" > "$UNITS/$new"
  fi
  if [ -d "$UNITS/$old.d" ] && [ ! -d "$UNITS/$new.d" ]; then
    say "carry over $old.d to $new.d: $(ls "$UNITS/$old.d" | tr '\n' ' ')"
    run cp -a "$UNITS/$old.d" "$UNITS/$new.d"
  fi
  run systemctl --user daemon-reload
  if [ "$enabled" = "enabled" ]; then run systemctl --user disable "$old"; run systemctl --user enable "$new"; fi
  if [ "$active" = "active" ]; then run systemctl --user stop "$old"; run systemctl --user start "$new"; fi
  say "keep $old in $BACKUP"
  run mkdir -p "$BACKUP"
  run mv "$UNITS/$old" "$BACKUP/"
  if [ -d "$UNITS/$old.d" ]; then run mv "$UNITS/$old.d" "$BACKUP/"; fi
  moved=1
done
[ $moved = 1 ] && run systemctl --user daemon-reload
if [ $DRY = 1 ]; then say "dry run: nothing changed"; else say "done: the forge/ shims can go"; fi

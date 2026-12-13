#!/bin/bash
# The update timer installed before the rename runs this path. Delete this file and forge/worker.ts once
# generator/live/migrate-host.sh has run on Ben's machine (its timer runs generator/live/update.sh directly).
exec "$(dirname "$0")/../../generator/live/update.sh" "$@"

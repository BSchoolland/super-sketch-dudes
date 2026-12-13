#!/usr/bin/env bash
# Waits for the sheet the worker started drawing into <work>/cells, then prints how it went.
# Usage: generator/tools/wait-sheet.sh <work>
set -euo pipefail
work=${1:?usage: generator/tools/wait-sheet.sh <work>}
for _ in $(seq 600); do
  if [ -f "$work/sheet.exit" ]; then
    cat "$work/sheet.log"
    exit "$(cat "$work/sheet.exit")"
  fi
  sleep 1
done
echo "the sheet has been drawing for 10 minutes and hasn't finished; its log so far:" >&2
cat "$work/sheet.log" >&2
exit 1

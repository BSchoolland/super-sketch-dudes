#!/bin/bash
# The worker unit's main process. `systemctl --user reload sketch-generator` hands over to a new worker on the checkout as
# it is now: the current one is told to drain (SIGUSR2: it claims nothing more and exits once its jobs are done) and the
# new one starts taking jobs at once. The current worker dying by itself ends the unit, so systemd restarts it.
cd "$(dirname "$0")/../.."
start() {
  node --import tsx generator/worker.ts &
  cur=$!
  echo "worker $cur started on $(git rev-parse --short HEAD)"
}
handoff() {
  echo "handing over: worker $cur drains"
  kill -USR2 "$cur"
  start
}
trap handoff HUP
start
while :; do
  wait "$cur"
  rc=$?
  # a HUP interrupts the wait; the worker it started is the one to wait on now
  kill -0 "$cur" 2>/dev/null && continue
  echo "worker $cur exited ($rc)"
  exit "$rc"
done

#!/bin/bash
# How many jobs a worker restart would cut short on one site, read over ssh: character and map jobs running or queued
# (a restart mid-map loses up to an hour of work), second passes only while one runs (a queued one waits for
# characters, so counting those could hold the worker on an old build for good).
# Usage: generator/live/busy.sh <site dir on ssd-server, e.g. sketch-battle>
set -euo pipefail
ssh ssd-server "cd ~/$1/server-data && python3 -c \"
import json, os
if os.path.exists('forge-jobs.json') and not os.path.islink('forge-jobs.json'): raise SystemExit('$1 still has forge-jobs.json: its server is on a build from before the rename')
def busy(f, states):
    if not os.path.exists(f): return 0
    j=json.load(open(f)); j=j if isinstance(j,list) else list(j.values())
    return sum(1 for x in j if x['status'] in states)
print(busy('character-jobs.json', ('running','queued')) + busy('map-jobs.json', ('running','queued')) + busy('polish-jobs.json', ('running',)))\""

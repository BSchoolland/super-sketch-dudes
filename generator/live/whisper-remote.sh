#!/bin/bash
# Puts this checkout's Whisper server on the Cell's laptop and restarts it there (whisper-remote.service).
# Usage: generator/live/whisper-remote.sh   (from the checkout; generator/live/update.sh runs it when the server's code changes)
set -euo pipefail
cd "$(dirname "$0")/../.."
HOST=root@192.168.1.125
SSH=(ssh -i "$HOME/.ssh/cell_admin" -o BatchMode=yes)
scp -q -i "$HOME/.ssh/cell_admin" generator/whisper-server.py generator/whisper_words.py "$HOST:/opt/whisper/"
scp -q -i "$HOME/.ssh/cell_admin" generator/live/whisper-remote.service "$HOST:/etc/systemd/system/whisper-remote.service"
"${SSH[@]}" "$HOST" 'chown whisper /opt/whisper/*.py && systemctl daemon-reload && systemctl enable -q whisper-remote && systemctl restart whisper-remote && systemctl is-active whisper-remote'

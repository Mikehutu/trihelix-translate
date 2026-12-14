#!/usr/bin/env bash
set -euo pipefail
PORT="${PORT:-8082}"
WIN_HOST=""
if grep -qiE 'microsoft|wsl' /proc/version 2>/dev/null; then
    WIN_HOST="$(ip route show default 2>/dev/null | awk '{print $3; exit}' || true)"
fi
for candidate in "127.0.0.1" "$WIN_HOST"; do
    [[ -z "$candidate" ]] && continue
    if HEALTH="$(curl -fsS -m 2 "http://${candidate}:${PORT}/health" 2>/dev/null)" && [[ "$HEALTH" == *'"trihelix"'* ]]; then
        echo "[translate] RUNNING at http://${candidate}:${PORT}/v1"
        echo "[translate] Health : ${HEALTH}"
        exit 0
    fi
done
echo "[translate] STOPPED (no /health on port ${PORT})"
exit 1

#!/usr/bin/env bash
# Start the local Hy-MT3-1.8B XDNA 2 NPU translation server (TriHelix v1.0.5 · port 8082).
# Supports native Linux x86_64 (`trihelix` + `libhrx.so`) and WSL2 (`trihelix.exe` + `hrx.dll`).
# Zero-config: auto-downloads TriHelix v1.0.5 + kernels and Hy-MT3-1.8B-v2.xdna (1.45 GB) on first run.
# Usage: ./start.sh [--fg] | PORT=8082 FAST_DECODE=1 ./start.sh
set -euo pipefail

IS_WSL=0
if grep -qiE 'microsoft|wsl' /proc/version 2>/dev/null && command -v wslpath >/dev/null 2>&1; then
    IS_WSL=1
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONF_FILE="${REPO_ROOT}/recipe.conf"
LOG_FILE="${REPO_ROOT}/.serve.log"
PID_FILE="${REPO_ROOT}/.serve.pid"

FG_MODE=0
[[ "${1:-}" == "--fg" ]] && FG_MODE=1

_ENV_HOST="${HOST:-}"
_ENV_PORT="${PORT:-}"
_ENV_MODEL_DIR="${MODEL_DIR:-}"
_ENV_MODEL="${HYMT_MODEL:-}"
_ENV_GGUF="${HYMT_GGUF:-}"
_ENV_MODE="${BACKEND:-}"
_ENV_FAST_DEC="${FAST_DECODE:-${ZIG_XDNA_HYMT_FAST_DECODE:-}}"
_ENV_CTX="${CTX:-${ZIG_XDNA_CTX:-}}"
_ENV_THREADS="${THREADS:-${ZIG_XDNA_THREADS:-}}"
_ENV_BIN="${TRIHELIX_BIN:-}"

if [[ -f "$CONF_FILE" ]]; then
    while IFS= read -r line || [[ -n "$line" ]]; do
        line="${line%$'\r'}"
        [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
        key="${line%%=*}"
        val="${line#*=}"
        key="$(echo "$key" | xargs)"
        val="${val#\"}" ; val="${val%\"}"
        val="${val#\'}" ; val="${val%\'}"
        [[ -n "$key" ]] && export "${key}=${val}"
    done < "$CONF_FILE"
fi

[[ -n "$_ENV_HOST" ]] && HOST="$_ENV_HOST"
[[ -n "$_ENV_PORT" ]] && PORT="$_ENV_PORT"
[[ -n "$_ENV_MODEL_DIR" ]] && MODEL_DIR="$_ENV_MODEL_DIR"
[[ -n "$_ENV_MODEL" ]] && HYMT_MODEL="$_ENV_MODEL"
[[ -n "$_ENV_GGUF" ]] && HYMT_GGUF="$_ENV_GGUF"
[[ -n "$_ENV_MODE" ]] && BACKEND="$_ENV_MODE"
[[ -n "$_ENV_FAST_DEC" ]] && ZIG_XDNA_HYMT_FAST_DECODE="$_ENV_FAST_DEC"
[[ -n "$_ENV_CTX" ]] && ZIG_XDNA_CTX="$_ENV_CTX"
[[ -n "$_ENV_THREADS" ]] && ZIG_XDNA_THREADS="$_ENV_THREADS"
[[ -n "$_ENV_BIN" ]] && TRIHELIX_BIN="$_ENV_BIN"

HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8082}"
TRIHELIX_VERSION="${TRIHELIX_VERSION:-v1.0.5}"
MODEL_DIR="${MODEL_DIR:-${REPO_ROOT}/models/hy-mt3-1.8b}"
HF_XDNA_REPO="${HF_XDNA_REPO:-hutubros-lab/Hy-MT3-1.8B-XDNA2}"
HF_XDNA_FILE="${HF_XDNA_FILE:-Hy-MT3-1.8B-v2.xdna}"
AUTO_DOWNLOAD="${AUTO_DOWNLOAD:-1}"
BACKEND="${BACKEND:-auto}" # auto | npu | cpu

export ZIG_XDNA_CTX="${ZIG_XDNA_CTX:-8192}"
export ZIG_XDNA_HYMT_FAST_DECODE="${ZIG_XDNA_HYMT_FAST_DECODE:-1}"
if [[ -n "${ZIG_XDNA_THREADS:-}" ]]; then
    export ZIG_XDNA_THREADS
fi

WIN_HOST=""
if [[ "$IS_WSL" == "1" ]]; then
    WIN_HOST="$(ip route show default 2>/dev/null | awk '{print $3; exit}')"
else
    ulimit -l unlimited 2>/dev/null || true
fi

for candidate in "127.0.0.1" "$WIN_HOST"; do
    [[ -z "$candidate" ]] && continue
    if HEALTH="$(curl -fsS -m 1 "http://${candidate}:${PORT}/health" 2>/dev/null)" && [[ "$HEALTH" == *'"trihelix"'* ]]; then
        echo "[translate] Already running at http://${candidate}:${PORT} -> ${HEALTH}"
        exit 0
    fi
done

to_win() {
    local p="$1"
    if [[ "$IS_WSL" != "1" || "$p" == "cpu" ]]; then
        echo "$p"
    elif [[ "$p" =~ ^[A-Za-z]:\\ ]]; then
        echo "$p"
    else
        wslpath -w "$p"
    fi
}

to_unix() {
    local p="$1"
    if [[ "$IS_WSL" == "1" && "$p" =~ ^[A-Za-z]:\\ ]]; then
        wslpath -u "$p"
    else
        echo "$p"
    fi
}

# 1. Locate or auto-download TriHelix v1.0.5 runtime bundle
if [[ "$IS_WSL" == "1" ]]; then
    if [[ -z "${TRIHELIX_BIN:-}" ]]; then
        for cand in "${REPO_ROOT}/bin/trihelix.exe" "${TRIHELIX_HOME:-}/bin/trihelix.exe"; do
            [[ -n "$cand" && -f "$cand" ]] && { TRIHELIX_BIN="$cand"; break; }
        done
    fi
    if [[ -z "${TRIHELIX_BIN:-}" && "$AUTO_DOWNLOAD" == "1" ]]; then
        BUNDLE_URL="https://github.com/Mikehutu/trihelix/releases/download/${TRIHELIX_VERSION}/trihelix-win-x64.zip"
        TMP_ZIP="${REPO_ROOT}/.trihelix-win-x64.zip"
        echo "[translate] Downloading TriHelix ${TRIHELIX_VERSION} (Windows x64 + XDNA 2 kernels)..."
        curl -fL --progress-bar "$BUNDLE_URL" -o "$TMP_ZIP"
        if command -v unzip >/dev/null 2>&1; then
            unzip -qo "$TMP_ZIP" -d "$REPO_ROOT"
        else
            python3 -m zipfile -e "$TMP_ZIP" "$REPO_ROOT"
        fi
        rm -f "$TMP_ZIP"
        TRIHELIX_BIN="${REPO_ROOT}/bin/trihelix.exe"
    fi
else
    if [[ -z "${TRIHELIX_BIN:-}" ]]; then
        for cand in "${REPO_ROOT}/bin/trihelix" "${TRIHELIX_HOME:-}/bin/trihelix" "$(command -v trihelix 2>/dev/null || true)"; do
            [[ -n "$cand" && -x "$cand" ]] && { TRIHELIX_BIN="$cand"; break; }
        done
    fi
    if [[ -z "${TRIHELIX_BIN:-}" && "$AUTO_DOWNLOAD" == "1" ]]; then
        BUNDLE_URL="https://github.com/Mikehutu/trihelix/releases/download/${TRIHELIX_VERSION}/trihelix-linux-x64.tar.gz"
        TMP_TGZ="${REPO_ROOT}/.trihelix-linux-x64.tar.gz"
        echo "[translate] Downloading TriHelix ${TRIHELIX_VERSION} (Linux x64 + libhrx.so + XDNA 2 kernels)..."
        curl -fL --progress-bar "$BUNDLE_URL" -o "$TMP_TGZ"
        tar -xzf "$TMP_TGZ" -C "$REPO_ROOT"
        rm -f "$TMP_TGZ"
        chmod +x "${REPO_ROOT}/bin/trihelix" "${REPO_ROOT}/bin/trihelix-forge" 2>/dev/null || true
        TRIHELIX_BIN="${REPO_ROOT}/bin/trihelix"
    fi
fi

if [[ -z "${TRIHELIX_BIN:-}" ]]; then
    echo "ERROR: TriHelix binary (v1.0.5+) not found. Set TRIHELIX_BIN or AUTO_DOWNLOAD=1." >&2
    exit 1
fi
EXE_UNIX="$(to_unix "$TRIHELIX_BIN")"

if [[ "$IS_WSL" == "1" ]]; then
    if [[ -z "${HRX_DLL:-}" && -f "$(dirname "$EXE_UNIX")/hrx.dll" ]]; then
        export HRX_DLL="$(to_win "$(dirname "$EXE_UNIX")/hrx.dll")"
    fi
else
    if [[ -z "${HRX_LIB:-}" && -f "${REPO_ROOT}/lib/libhrx.so" ]]; then
        export HRX_LIB="${REPO_ROOT}/lib/libhrx.so"
    fi
fi

# 2. Pick NPU kernels vs CPU backend
NPU_ARG="cpu"
if [[ "$BACKEND" != "cpu" ]]; then
    B4_CAND="${ZIG_XDNA_UNIV_B4_DIR:-${REPO_ROOT}/kernels/build-univ-b4}"
    B4_UNIX="$(to_unix "$B4_CAND")"
    if [[ -f "${B4_UNIX}/universal_int4_b4.xclbin" ]]; then
        if [[ "$IS_WSL" == "1" || -e /dev/accel/accel0 ]]; then
            NPU_ARG="$(to_win "$B4_UNIX")"
        fi
    fi
    B16_CAND="${ZIG_XDNA_UNIV_B16_DIR:-${REPO_ROOT}/kernels/build-univ-b16}"
    B16_UNIX="$(to_unix "$B16_CAND")"
    if [[ -f "${B16_UNIX}/universal_int4_b16.xclbin" ]]; then
        export ZIG_XDNA_UNIV_B16_DIR="$(to_win "$B16_UNIX")"
    fi
fi

# 3. Locate or auto-download Hy-MT3-1.8B-v2.xdna (or auto-forge if HYMT_GGUF is provided)
MODEL_FILE="${HYMT_MODEL:-${MODEL_DIR}/${HF_XDNA_FILE}}"
MODEL_UNIX="$(to_unix "$MODEL_FILE")"

if [[ ! -f "$MODEL_UNIX" ]]; then
    if [[ -n "${HYMT_GGUF:-}" ]]; then
        GGUF_UNIX="$(to_unix "$HYMT_GGUF")"
        FORGE_BIN=""
        if [[ "$IS_WSL" == "1" ]]; then
            for fc in "$(dirname "$EXE_UNIX")/trihelix-forge.exe" "${REPO_ROOT}/bin/trihelix-forge.exe"; do
                [[ -f "$fc" ]] && { FORGE_BIN="$fc"; break; }
            done
        else
            for fc in "$(dirname "$EXE_UNIX")/trihelix-forge" "${REPO_ROOT}/bin/trihelix-forge"; do
                [[ -x "$fc" ]] && { FORGE_BIN="$fc"; break; }
            done
        fi
        if [[ -f "$GGUF_UNIX" && -n "$FORGE_BIN" ]]; then
            mkdir -p "$(dirname "$MODEL_UNIX")"
            echo "[translate] Auto-forging ${MODEL_UNIX} from ${GGUF_UNIX} (~30s)..."
            "$FORGE_BIN" quantize "$(to_win "$GGUF_UNIX")" "$(to_win "$MODEL_UNIX")" < /dev/null
        fi
    fi
fi

if [[ ! -f "$MODEL_UNIX" ]]; then
    if [[ "$AUTO_DOWNLOAD" == "1" ]]; then
        mkdir -p "$(dirname "$MODEL_UNIX")"
        URL="https://huggingface.co/${HF_XDNA_REPO}/resolve/main/${HF_XDNA_FILE}"
        echo "[translate] Downloading ${HF_XDNA_FILE} (1.45 GB) from ${HF_XDNA_REPO}..."
        curl -fL -C - --progress-bar "$URL" -o "${MODEL_UNIX}.part"
        mv -f "${MODEL_UNIX}.part" "$MODEL_UNIX"
    else
        echo "ERROR: Missing ${MODEL_UNIX}. Set AUTO_DOWNLOAD=1 or HYMT_MODEL." >&2
        exit 1
    fi
fi
MODEL_ARG="$(to_win "$MODEL_UNIX")"

export WSLENV="TRIHELIX_KV_QUANT:TRIHELIX_SPIN_ITERS:HRX_DLL:ZIG_XDNA_CTX:ZIG_XDNA_THREADS:ZIG_XDNA_UNIV_B16_DIR:ZIG_XDNA_HYMT_FAST_DECODE${WSLENV:+:$WSLENV}"

if [[ "$FG_MODE" == "1" ]]; then
    exec "$EXE_UNIX" serve-hymt "$NPU_ARG" "$MODEL_ARG" "$PORT" "$HOST" < /dev/null
fi

echo "[translate] Starting Hy-MT3-1.8B on http://${HOST}:${PORT}/v1 (backend=${NPU_ARG}, log=${LOG_FILE})..."
nohup "$EXE_UNIX" serve-hymt "$NPU_ARG" "$MODEL_ARG" "$PORT" "$HOST" > "$LOG_FILE" 2>&1 < /dev/null &
echo $! > "$PID_FILE"

for _ in $(seq 1 30); do
    for candidate in "127.0.0.1" "$WIN_HOST"; do
        [[ -z "$candidate" ]] && continue
        if HEALTH="$(curl -fsS -m 1 "http://${candidate}:${PORT}/health" 2>/dev/null)" && [[ "$HEALTH" == *'"trihelix"'* ]]; then
            echo "[translate] READY at http://${candidate}:${PORT}/v1"
            echo "[translate] Health: ${HEALTH}"
            exit 0
        fi
    done
    sleep 1
done

echo "[translate] Timed out waiting for /health. Check ${LOG_FILE}" >&2
tail -n 20 "$LOG_FILE" >&2 || true
exit 1

#!/usr/bin/env bash
# Register the TriHelix Translate Native Messaging Host (com.trihelix.translate) on Linux
# for Brave, Chrome, and Chromium (no sudo required).
# Usage: ./native-host/install-host.sh [--extension-id <32-char-id>]
set -euo pipefail

HOST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOST_BIN="${HOST_DIR}/trihelix_host.py"
HOST_NAME="com.trihelix.translate"
chmod +x "$HOST_BIN"

EXT_ID=""
if [[ "${1:-}" == "--extension-id" && -n "${2:-}" ]]; then
    EXT_ID="$2"
elif [[ -n "${1:-}" ]]; then
    EXT_ID="$1"
fi

if [[ -z "$EXT_ID" ]]; then
    EXT_ID="$(python3 - <<'PY'
import glob, json, os
bases = [
    os.path.expanduser("~/.config/BraveSoftware/Brave-Browser"),
    os.path.expanduser("~/.config/google-chrome"),
    os.path.expanduser("~/.config/chromium"),
]
ids = []
for base in bases:
    for pf in glob.glob(os.path.join(base, "*", "*Preferences")):
        try:
            with open(pf, "r", encoding="utf-8") as f:
                data = json.load(f)
            for eid, info in (data.get("extensions", {}).get("settings", {}) or {}).items():
                p = str(info.get("path", ""))
                nm = str((info.get("manifest") or {}).get("name", ""))
                if ("trihelix-translate" in p and "extension" in p) or nm.startswith("TriHelix Translate"):
                    if eid not in ids:
                        ids.append(eid)
        except Exception:
            pass
print(",".join(ids))
PY
)"
fi

if [[ -z "$EXT_ID" ]]; then
    echo "Open brave://extensions (or chrome://extensions) and copy the 32-letter ID under 'TriHelix Translate'."
    read -r -p "Paste Extension ID: " EXT_ID
fi

if [[ -z "$EXT_ID" ]]; then
    echo "ERROR: Extension ID is required." >&2
    exit 1
fi

MANIFEST_JSON="$(python3 - "$HOST_NAME" "$HOST_BIN" "$EXT_ID" <<'PY'
import json, sys
name, path, ids = sys.argv[1], sys.argv[2], [x.strip().lower() for x in sys.argv[3].split(",") if x.strip()]
obj = {
    "name": name,
    "description": "TriHelix Translate local XDNA 2 NPU on-demand wake/sleep controller",
    "path": path,
    "type": "stdio",
    "allowed_origins": [f"chrome-extension://{i}/" for i in ids],
}
print(json.dumps(obj, indent=2))
PY
)"

for target_dir in \
    "$HOME/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts" \
    "$HOME/.config/google-chrome/NativeMessagingHosts" \
    "$HOME/.config/chromium/NativeMessagingHosts"; do
    mkdir -p "$target_dir"
    printf '%s\n' "$MANIFEST_JSON" > "${target_dir}/${HOST_NAME}.json"
done

echo "[trihelix-host] Registered ${HOST_NAME} -> ${HOST_BIN}"
echo "[trihelix-host] Reload the extension on brave://extensions to activate Start/Stop + Auto-Wake."

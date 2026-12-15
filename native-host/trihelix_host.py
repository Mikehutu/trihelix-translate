#!/usr/bin/env python3
"""TriHelix Translate — Linux Chrome/Brave/Chromium Native Messaging Host (com.trihelix.translate)."""
import json
import os
import signal
import struct
import subprocess
import sys
import time
import urllib.request

HOST_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(HOST_DIR)
CONF_FILE = os.path.join(REPO_ROOT, "recipe.conf")
PID_FILE = os.path.join(REPO_ROOT, ".serve.pid")


def load_config():
    cfg = {}
    if os.path.isfile(CONF_FILE):
        with open(CONF_FILE, "r", encoding="utf-8") as f:
            for raw in f:
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                cfg[k.strip()] = v.strip().strip('"').strip("'")
    return cfg


def probe_health(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=0.8) as r:
            data = json.loads(r.read().decode("utf-8"))
            if isinstance(data, dict) and data.get("engine") == "trihelix":
                return data
    except Exception:
        pass
    return None


def read_pid():
    try:
        with open(PID_FILE, "r", encoding="utf-8") as f:
            return int(f.read().strip())
    except Exception:
        return None


def read_msg():
    raw_len = sys.stdin.buffer.read(4)
    if len(raw_len) < 4:
        return None
    msg_len = struct.unpack("<I", raw_len)[0]
    if msg_len <= 0 or msg_len > 1048576:
        return None
    payload = sys.stdin.buffer.read(msg_len)
    if len(payload) < msg_len:
        return None
    return json.loads(payload.decode("utf-8"))


def write_msg(obj):
    raw = json.dumps(obj, separators=(",", ":")).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(raw)))
    sys.stdout.buffer.write(raw)
    sys.stdout.buffer.flush()


def handle_cmd(req):
    cfg = load_config()
    port = int(cfg.get("PORT", os.environ.get("PORT", "8082")))
    cmd = req.get("cmd", "")

    if cmd == "ping":
        return {"ok": True, "host": "com.trihelix.translate", "platform": "linux", "port": port}

    if cmd == "status":
        h = probe_health(port)
        return {"ok": True, "running": h is not None, "pid": read_pid(), "port": port, "health": h}

    if cmd == "start":
        h = probe_health(port)
        if h is not None:
            return {"ok": True, "running": True, "alreadyRunning": True, "pid": read_pid(), "port": port, "startedMs": 0, "health": h}
        t0 = time.monotonic()
        env = os.environ.copy()
        env["AUTO_DOWNLOAD"] = "0"
        proc = subprocess.run(
            [os.path.join(REPO_ROOT, "start.sh")],
            cwd=REPO_ROOT,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            close_fds=True,
            start_new_session=True,
            text=True,
            timeout=20,
        )
        h = probe_health(port)
        if h is not None:
            return {
                "ok": True,
                "running": True,
                "alreadyRunning": False,
                "pid": read_pid(),
                "port": port,
                "startedMs": int((time.monotonic() - t0) * 1000),
                "health": h,
            }
        err = (proc.stderr or proc.stdout or "start.sh failed").strip().splitlines()[-1:]
        return {"ok": False, "running": False, "error": err[0] if err else "Failed to start TriHelix"}

    if cmd == "stop":
        pid = read_pid()
        if pid:
            try:
                os.kill(pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                os.remove(PID_FILE)
            except OSError:
                pass
        else:
            subprocess.run([os.path.join(REPO_ROOT, "stop.sh")], cwd=REPO_ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        for _ in range(20):
            if probe_health(port) is None:
                break
            time.sleep(0.05)
        return {"ok": True, "running": False, "port": port}

    return {"ok": False, "error": f"Unknown command: {cmd}"}


def main():
    while True:
        req = read_msg()
        if req is None:
            break
        try:
            write_msg(handle_cmd(req))
        except Exception as exc:
            write_msg({"ok": False, "error": str(exc)})


if __name__ == "__main__":
    main()

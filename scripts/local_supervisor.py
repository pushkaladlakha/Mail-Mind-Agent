#!/usr/bin/env python3
"""Launch one user-owned Mail Mind instance and stop it via a private socket."""

import argparse
import fcntl
import json
import os
import signal
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "http://127.0.0.1:8080"
DEFAULT_DIR = Path.home() / "Library" / "Application Support" / "Mail Mind"
LOOPBACK = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def control(folder, command):
    try:
        with socket.socket(socket.AF_UNIX) as connection:
            connection.settimeout(1)
            connection.connect(str(folder / "control.sock"))
            connection.sendall(command.encode())
            return json.loads(connection.recv(4096))
    except (OSError, ValueError):
        return None


def app_ready(runtime):
    try:
        with LOOPBACK.open(f"{ORIGIN}/mailmind-local-ready.json", timeout=1) as res:
            ui = json.load(res)
        request = urllib.request.Request("http://127.0.0.1:8765/health",
                                         headers={"Authorization": f'Bearer {runtime["api_key"]}'})
        with LOOPBACK.open(request, timeout=1) as res:
            api = json.load(res)
        return ui["build"] == runtime["build"] and api == {"mode": "local", "ready": True}
    except (OSError, ValueError, KeyError):
        return False


def serve(folder, runtime):
    sys.path.insert(0, str(ROOT / "backend"))
    from local_gemma import server_command

    control_path = folder / "control.sock"
    with (folder / "instance.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        control_path.unlink(missing_ok=True)
        with socket.socket(socket.AF_UNIX) as listener:
            listener.bind(str(control_path))
            listener.listen(8)
            listener.settimeout(0.2)
            children = []
            stopping = False

            def stop(*_):
                nonlocal stopping
                stopping = True

            signal.signal(signal.SIGTERM, stop)
            signal.signal(signal.SIGINT, stop)

            def start(command, label, cwd, env):
                with (folder / (label + ".log")).open("w") as log:
                    child = subprocess.Popen(command, cwd=cwd, env=env, stdout=log, stderr=log)
                children.append(child)
                return child

            dev_env = {k: v for k, v in os.environ.items() if not k.startswith(
                ("LLAMA_ARG_", "BACKEND_API_URL", "LLM_", "VITE_FIREBASE_", "NEON_", "IMAP_", "GOOGLE_CALENDAR_")
            )}
            env = {
                **dev_env, "MAILMIND_MODE": "local", "MAILMIND_DATA_DIR": str(folder),
                "MAILMIND_LOCAL_API_KEY": runtime["api_key"], "MAILMIND_BUILD": runtime["build"], "HOST": "127.0.0.1", "PORT": "8080",
                "NITRO_HOST": "127.0.0.1", "NITRO_PORT": "8080", "NODE_USE_ENV_PROXY": "0",
                "PYTHONDONTWRITEBYTECODE": "1",
            }
            try:
                for port in (8080, 8765):
                    with socket.socket() as check:
                        check.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                        try:
                            check.bind(("127.0.0.1", port))
                        except OSError as exc:
                            raise RuntimeError(f"Port {port} is occupied. Stop the other service and retry.") from exc

                api = start([sys.executable, "-m", "uvicorn", "local_api:from_environment", "--factory",
                             "--host", "127.0.0.1", "--port", "8765", "--no-access-log",
                             "--timeout-graceful-shutdown", "4"], "api", ROOT / "backend", env)
                ui = start([runtime["node"], runtime["web_entry"]], "web", ROOT, env)
                model = None
                try:
                    manifest = json.loads((folder / "model.json").read_text())
                    model = start(server_command(manifest), "gemma", folder, env)
                except (OSError, ValueError, KeyError):
                    print("Gemma startup unavailable; serving the cached inbox.", flush=True)

                while not stopping:
                    if api.poll() is not None or ui.poll() is not None:
                        raise RuntimeError("A Mail Mind service exited. See api.log and web.log.")
                    try:
                        conn, _ = listener.accept()
                    except socket.timeout:
                        continue
                    with conn:
                        try:
                            conn.settimeout(1)
                            request = conn.recv(64).decode()
                            if request == "stop":
                                stopping = True
                            conn.sendall(json.dumps({
                                "pid": os.getpid(), "ready": not stopping and app_ready(runtime),
                                "model_pid": model.pid if model and model.poll() is None else None,
                            }).encode())
                        except (OSError, UnicodeError):
                            continue
            finally:
                control_path.unlink(missing_ok=True)
                for child in reversed(children):
                    if child.poll() is None:
                        child.terminate()
                for child in reversed(children):
                    try:
                        child.wait(timeout=8)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("launch", "serve", "stop", "status"))
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DIR)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    folder = args.data_dir.resolve()
    if args.action == "status":
        print(json.dumps(control(folder, "status")))
        return
    if args.action == "stop":
        if control(folder, "stop"):
            # The process lock is released only after all children exit.
            with (folder / "instance.lock").open("a") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
        print("Mail Mind stopped.")
        return
    runtime = json.loads((folder / "runtime.json").read_text())
    if args.action == "serve":
        serve(folder, runtime)
        return
    existing = control(folder, "status")
    proc = None
    if not existing:
        with (folder / "launcher.log").open("a") as log:
            proc = subprocess.Popen([sys.executable, __file__, "serve", "--data-dir", str(folder)],
                                    stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                    start_new_session=True)
    for _ in range(120):
        status = control(folder, "status")
        if status and status["ready"]:
            if not args.no_browser:
                subprocess.run(["/usr/bin/open", f"{ORIGIN}/"], check=True)
            print(f"Mail Mind ready at {ORIGIN}")
            return
        if proc and proc.poll() not in (None, 0) and not status:
            break
        time.sleep(0.25)
    raise SystemExit(f"Mail Mind did not start. See {folder / 'launcher.log'}")


if __name__ == "__main__":
    main()

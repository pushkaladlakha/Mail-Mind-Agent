"""Install the local UI build and write two Finder launch commands."""

import argparse
import json
import os
import secrets
import shlex
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def install(data, node, shortcut_dir):
    os.umask(0o077)
    frontend = HERE.parent / "frontend"
    descriptor = frontend / ".mailmind-local" / "nitro.json"
    config = json.loads(descriptor.read_text())
    if config["preset"] != "node-server":
        raise RuntimeError("Expected a local Node build.")
    server = (descriptor.parent / config["serverEntry"]).resolve()
    public = (descriptor.parent / config["publicDir"]).resolve()
    if server.parent.parent != public.parent:
        raise RuntimeError("Local build outputs do not share a root directory.")
    build = secrets.token_hex(12)
    target = data / "app" / build
    shutil.copytree(public.parent, target)
    runtime = data / "runtime.json"
    old = json.loads(runtime.read_text()) if runtime.exists() else {}
    payload = {
        "api_key": secrets.token_urlsafe(32), "node": str(node.resolve()),
        "web_entry": str(target / server.relative_to(public.parent)), "build": build,
    }
    pending = runtime.with_suffix(".tmp")
    pending.write_text(json.dumps(payload, indent=2))
    pending.replace(runtime)
    old_build = old.get("build", "")
    if len(old_build) == 24 and all(c in "0123456789abcdef" for c in old_build):
        shutil.rmtree(data / "app" / old_build, ignore_errors=True)
    shortcut_dir.mkdir(parents=True, exist_ok=True)
    for label, action in (("Mail Mind.command", "launch"), ("Stop Mail Mind.command", "stop")):
        cmd = shlex.join([sys.executable, str(HERE / "local_supervisor.py"), action, "--data-dir", str(data)])
        path = shortcut_dir / label
        path.write_text(f"#!/bin/bash\nexec {cmd}\n")
        path.chmod(0o700)
        print(path)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--node", type=Path, required=True)
    parser.add_argument("--shortcut-dir", type=Path, default=Path.home() / "Desktop")
    args = parser.parse_args()
    install(args.data_dir.resolve(), args.node, args.shortcut_dir)

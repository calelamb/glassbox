#!/usr/bin/env python3
"""Open Glassbox in VS Code and watch the Docker agent run against a local test service."""

import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "demos"))
from run import query, run_demo


def check_extension(code):
    installed = subprocess.check_output([code, "--list-extensions", "--show-versions"],
                                        text=True, timeout=45)
    version = re.search(r"^glassbox\.inspector@(\d+)\.(\d+)\.(\d+)", installed, re.MULTILINE)
    if not version or tuple(map(int, version.groups())) < (0, 1, 1):
        raise RuntimeError("Glassbox extension 0.1.1 or newer is required. From the checkout, run "
                           "integrations/package.sh dist and then "
                           f"{code} --install-extension dist/glassbox.vsix --force. "
                           "Reload VS Code if it was already running.")


def ensure_recorder(cli, port):
    def healthy():
        try:
            return query(port, "/api/health")["version"] == 1
        except ConnectionRefusedError:
            return False

    if healthy():
        return
    with tempfile.NamedTemporaryFile(prefix="glassbox-recorder-", suffix=".log", delete=False) as log:
        process = subprocess.Popen([cli, "serve", "--listen", f"127.0.0.1:{port}"],
                                   stdin=subprocess.DEVNULL, stdout=log,
                                   stderr=subprocess.STDOUT, start_new_session=True)
        for _ in range(100):
            if healthy():
                print(f"Started local Glassbox recorder (PID {process.pid}). Log: {log.name}", flush=True)
                return
            if process.poll() is not None:
                break
            time.sleep(0.1)
        raise RuntimeError(f"Recorder failed to become ready. See {log.name}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", help="a fresh Docker-compatible run name (default: generated)")
    parser.add_argument("--output", type=Path, help="empty directory for the receipt and recording")
    parser.add_argument("--code", default=os.environ.get("GLASSBOX_VSCODE", "code"),
                        help="VS Code CLI executable")
    parser.add_argument("--cli", default=os.environ.get("GLASSBOX") or shutil.which("glassbox")
                        or str(ROOT / "bin/glassbox"), help="Glassbox CLI executable")
    parser.add_argument("--pace", type=float, default=3.5, help="seconds between agent steps")
    parser.add_argument("--lead-in", type=float, default=8, help="seconds to focus the sidebar before work starts")
    parser.add_argument("--port", type=int, default=7337, help="recorder port, matching VS Code's glassbox.port")
    args = parser.parse_args()
    if not (0 <= args.pace < float("inf") and 0 <= args.lead_in < float("inf") and 1 <= args.port <= 65535):
        parser.error("timings must be finite and nonnegative, and port must be in 1–65535")
    args.url = f"http://127.0.0.1:{args.port}"
    args.scenario = "agent"

    def open_sidebar(run_id):
        uri = "vscode://glassbox.inspector/sidebar?" + urlencode({"run": run_id, "zoom": 1})
        print("Opening the Glassbox sidebar. If VS Code asks to open the URI, choose Open.", flush=True)
        subprocess.run([args.code, "--open-url", uri], check=True, timeout=45)

    try:
        check_extension(args.code)
        ensure_recorder(args.cli, args.port)
        run_demo(args, on_ready=open_sidebar)
    except (KeyError, ValueError, RuntimeError, OSError, subprocess.SubprocessError) as error:
        parser.exit(1, f"Glassbox demo: {error}\n")


if __name__ == "__main__":
    main()

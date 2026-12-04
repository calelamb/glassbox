#!/usr/bin/env python3
"""Run either Glassbox Docker acceptance workload against a local recorder."""

import argparse
import contextlib
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import urlencode, urlsplit
import uuid


HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
IMAGE = "python@sha256:c5ba3deef00c7758561a0f03c26f44f10589263d40e732b8748e0d1f38f6dd89"
SECRET_FIXTURE = "gbx-demo-fixture-67e43c42"


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True, timeout=180).strip()


def query(port, path):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        conn.request("GET", path)
        response = conn.getresponse()
        data = response.read()
        if response.status != 200:
            raise RuntimeError(f"GET {path} returned HTTP {response.status}")
        return json.loads(data)
    finally:
        conn.close()


def until(fetch, description, timeout=12):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = fetch()
        if result:
            return result
        time.sleep(0.12)
    raise RuntimeError(f"Timed out waiting for {description}")


def find_run(port, run_id):
    return next((run for run in query(port, "/api/runs") if run["id"] == run_id), None)


def events(port, run_id):
    query_string = urlencode({"run": run_id, "limit": 1000})
    return query(port, f"/api/events?{query_string}")["events"]


@contextlib.contextmanager
def local_service():
    requests = []

    class TestService(BaseHTTPRequestHandler):
        def do_GET(self):
            requests.append(self.path)
            time.sleep(0.9)
            body = b'{"status":"accepted"}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), TestService) as service:
        thread = threading.Thread(target=service.serve_forever, daemon=True)
        thread.start()
        try:
            yield service.server_port, requests
        finally:
            service.shutdown()
            thread.join()


def stage(output, kind):
    if kind == "agent":
        (output / "task.txt").write_text("Run tests, check policy, and write a receipt.\n")
        return
    width, height = 128, 96
    pixels = bytes(channel for y in range(height) for x in range(width)
                   for channel in (2 * x, 2 * y, 160 if (x // 16 + y // 16) % 2 else 32))
    (output / "photo.ppm").write_bytes(f"P6\n{width} {height}\n255\n".encode() + pixels)


def verify_run(scenario, captured, output, requests):
    if not any(event["kind"] == "lifecycle" and event["operation"] == "die"
               and event.get("outcome") == "ok" for event in captured):
        raise RuntimeError("missing Docker exit evidence")
    application = [event for event in captured if event["source"] in {"app.demo", "policy.demo"}]
    if any(SECRET_FIXTURE in json.dumps(event) for event in application):
        raise RuntimeError("fixture secret escaped collector sanitization")
    if scenario == "worker":
        operations = [(event["kind"], event["operation"], event["phase"]) for event in application]
        expected = [("file", "read", "instant"), ("tool", "resize", "start"),
                    ("tool", "resize", "finish"), ("file", "write", "instant")]
        if operations != expected or not (output / "thumbnail.png").read_bytes().startswith(b"\x89PNG\r\n\x1a\n"):
            raise RuntimeError("thumbnail evidence or output differs from expected")
        return application[-1]["id"]
    if requests != ["/allowed"]:
        raise RuntimeError(f"local service recorded unexpected requests {requests!r}")
    receipt = json.loads((output / "receipt.json").read_text())
    if receipt != {"service_status": "accepted", "tests": "passed"}:
        raise RuntimeError("receipt differs from expected")
    tests_finished = [event for event in application if event["kind"] == "tool"
                      and event["operation"] == "run-tests" and event["phase"] == "finish"]
    if (len(tests_finished) != 1 or tests_finished[0].get("outcome") != "ok"
            or tests_finished[0].get("evidence", {}).get("exitCode") != "0"):
        raise RuntimeError("missing passing test evidence")
    denied = [event for event in application if event["kind"] == "policy" and event.get("outcome") == "denied"]
    network = [event for event in application if event["kind"] == "network"]
    denial_evidence = denied[0].get("evidence", {}) if len(denied) == 1 else {}
    if denial_evidence.get("decision") != "deny" or denial_evidence.get("bytesSent") != "0":
        raise RuntimeError("missing local policy denial before the HTTP transport opened")
    if len(network) != 2 or network[0]["phase"] != "start" or network[1]["phase"] != "finish":
        raise RuntimeError("missing paired request and response")
    if (network[0]["correlationId"] != network[1]["correlationId"] or
        network[1].get("evidence", {}).get("status") != "200" or
        any(event["target"]["path"] != "/allowed" for event in network)):
        raise RuntimeError("network events do not establish the allowed request and HTTP 200")
    return denied[0]["id"]


def command(cli, *args, **kwargs):
    return subprocess.run([cli, *args], check=True, timeout=25, **kwargs)


def run_demo(args, on_ready=None):
    parsed = urlsplit(args.url)
    if parsed.scheme != "http" or parsed.hostname != "127.0.0.1" or parsed.path not in {"", "/"}:
        raise ValueError("Docker demos need a daemon on http://127.0.0.1:<port> on the Linux Docker host")
    port = parsed.port or 80
    url = f"http://127.0.0.1:{port}"
    query(port, "/api/runs")
    cli = args.cli
    if args.output:
        output = args.output.resolve()
        output.mkdir(parents=True, exist_ok=True)
        if any(output.iterdir()):
            raise ValueError("--output must point to an empty directory")
    else:
        output = Path(tempfile.mkdtemp(prefix=f"glassbox-{args.scenario}-"))
    stage(output, args.scenario)
    run_id = args.run or f"demo-{args.scenario}-{uuid.uuid4().hex[:8]}"
    if find_run(port, run_id):
        raise ValueError("Choose a new run ID to keep this workload separate")
    env = os.environ | {"GLASSBOX_URL": url}
    invocation = [cli] if url == "http://127.0.0.1:7337" else ["env", f"GLASSBOX_URL={url}", cli]
    if args.scenario == "agent":
        service = local_service()
    else:
        service = contextlib.nullcontext((None, []))
    runtime = None
    try:
        with service as (service_port, requests):
            workload = ["python", "-B", "/demo/workload.py", args.scenario, "--run", run_id,
                        "--collector-port", str(port), "--pace", str(args.pace)]
            if service_port is not None:
                workload += ["--service-port", str(service_port)]
            startup = 'while [ ! -f /output/.sandbox ]; do sleep 0.1; done; exec "$@" --sandbox "$(cat /output/.sandbox)"'
            runtime = docker(
                "run", "-d", "--name", run_id, "--network", "host", "--user", f"{os.getuid()}:{os.getgid()}",
                "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only",
                "--volume", f"{HERE}:/demo:ro", "--volume", f"{output}:/output",
                IMAGE, "sh", "-c", startup, "glassbox-demo", *workload,
            )
            command(cli, "attach", runtime, "--run", run_id, env=env)
            run = until(lambda: find_run(port, run_id), "the Docker recorder to register the run")
            print(f"Watch this run with {shlex.join([*invocation, 'open', run_id])}", flush=True)
            if on_ready:
                on_ready(run_id)
            print(f"Demo starts in {args.lead_in:g}s. Output directory is {output}", flush=True)
            time.sleep(args.lead_in)
            marker = output / ".sandbox.tmp"
            marker.write_text(run["sandboxId"])
            marker.replace(output / ".sandbox")
            exit_code = docker("wait", runtime)
            logs = docker("logs", runtime)
            if logs:
                print(logs, flush=True)
            if exit_code != "0":
                raise RuntimeError(f"demo container exited {exit_code}")
        def exited():
            captured = events(port, run_id)
            return captured if any(event["operation"] == "die" and event["source"] == "docker.events"
                                   for event in captured) else None

        captured = until(exited, "Docker exit evidence")
        chosen = verify_run(args.scenario, captured, output, requests)
    finally:
        if runtime:
            docker("rm", "--force", runtime)
    (output / ".sandbox").unlink(missing_ok=True)
    archive = output / "recording.jsonl"
    command(cli, "record", run_id, str(archive), env=env)
    if SECRET_FIXTURE in archive.read_text():
        raise RuntimeError("fixture secret escaped the recording")
    print(f"Recorded {run_id} in {archive}")
    print(f"Open event {chosen} with {shlex.join([*invocation, 'open', run_id, chosen])}")
    print(f"Inspect from the terminal with {shlex.join([*invocation, 'tui', run_id, chosen])}")
    print(f"Replay with {shlex.join([*invocation, 'replay', str(archive)])}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scenario", choices=["agent", "worker"])
    parser.add_argument("--cli", default=os.environ.get("GLASSBOX", str(ROOT / "bin" / "glassbox")))
    parser.add_argument("--url", default=os.environ.get("GLASSBOX_URL", "http://127.0.0.1:7337"))
    parser.add_argument("--output", type=Path, help="an empty directory for this run's artifacts")
    parser.add_argument("--run", help="a new run ID to select in the viewer")
    parser.add_argument("--pace", type=float, default=0.9, help="seconds between major workload steps")
    parser.add_argument("--lead-in", type=float, default=3.0, help="seconds to open the viewer before work begins")
    args = parser.parse_args()
    if args.pace < 0 or args.lead_in < 0:
        parser.error("timing options must be nonnegative")
    try:
        run_demo(args)
    except (ValueError, RuntimeError, OSError, subprocess.SubprocessError) as error:
        sys.exit(f"Glassbox demo: {error}")


if __name__ == "__main__":
    main()

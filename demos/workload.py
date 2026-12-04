"""Two real workloads instrumented with the Glassbox v1 local event API."""

import argparse
from datetime import datetime, timezone
import http.client
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import time
import zlib


class Reporter:
    def __init__(self, args):
        self.args = args
        is_agent = args.scenario == "agent"
        self.actor = {
            "id": "scripted-developer-agent" if is_agent else "image-worker",
            "name": "Scripted developer agent" if is_agent else "Thumbnail worker",
            "kind": "agent" if is_agent else "worker",
            "pid": os.getpid(),
        }
        self.count = 0

    def __call__(self, kind, operation, phase, target=None, outcome=None, correlation=None,
                 source="app.demo", actor=None, evidence=None, parent=None):
        self.count += 1
        event_id = f"{self.args.run}-{self.count:03d}"
        event = {
            "version": 1,
            "id": event_id,
            "runId": self.args.run,
            "sandboxId": self.args.sandbox,
            "ts": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "actor": actor or self.actor,
            "kind": kind,
            "operation": operation,
            "phase": phase,
            "source": source,
        }
        for key, value in (("target", target), ("outcome", outcome), ("correlationId", correlation),
                           ("evidence", evidence), ("parentId", parent)):
            if value is not None:
                event[key] = value
        connection = http.client.HTTPConnection("127.0.0.1", self.args.collector_port, timeout=5)
        try:
            connection.request("POST", "/api/events", json.dumps(event),
                               {"Content-Type": "application/json"})
            response = connection.getresponse()
            payload = response.read()
            if response.status // 100 != 2:
                raise RuntimeError(f"collector rejected {event_id}: HTTP {response.status} {payload!r}")
        finally:
            connection.close()
        return event_id


def file_target(path):
    return {"kind": "file", "name": path.name, "path": str(path)}


def request(route, port, report):
    """Apply the local test policy before creating a request connection."""
    target = {"kind": "endpoint", "name": route, "path": route, "host": "127.0.0.1", "port": port}
    correlation = f"http-{route.strip('/')}"
    allowed = route == "/allowed"
    policy_evidence = {"rule": "Only /allowed on the local test service",
                       "decision": "allow" if allowed else "deny",
                       "reason": "Decision made before opening transport"}
    if not allowed:
        policy_evidence["bytesSent"] = "0"
    decision = report(
        kind="policy", operation="authorize", phase="instant", target=target,
        outcome="ok" if allowed else "denied", correlation=correlation, source="policy.demo",
        evidence=policy_evidence,
    )
    if not allowed:
        return None
    started = report(kind="network", operation="request", phase="start", target=target,
                     correlation=correlation, parent=decision, evidence={"method": "GET"})
    evidence = {"method": "GET"}
    outcome = "error"
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        connection.request("GET", route)
        response = connection.getresponse()
        evidence["status"] = str(response.status)
        body = json.loads(response.read())
        if response.status != 200 or body != {"status": "accepted"}:
            raise ValueError(f"unexpected response from local test service ({response.status})")
        outcome = "ok"
        return body["status"]
    finally:
        connection.close()
        report(kind="network", operation="response", phase="finish", target=target,
               correlation=correlation, parent=started, outcome=outcome, evidence=evidence)


def agent(output, service_port, report, pace=0):
    task = output / "task.txt"
    instruction = task.read_text().strip()
    if not instruction:
        raise ValueError("empty task file")
    report(kind="file", operation="read", phase="instant", outcome="ok", target=file_target(task))
    time.sleep(pace)

    checks = Path(__file__).with_name("demo_checks.py")
    test_target = {"kind": "tool", "name": "python unittest", "path": str(checks)}
    started = report(kind="tool", operation="run-tests", phase="start", target=test_target,
                     correlation="unit-tests",
                     evidence={"detail": f"python {checks}",
                               "authorization": "Bearer gbx-demo-fixture-67e43c42"})
    with subprocess.Popen([sys.executable, str(checks)]) as child:
        child_actor = {"id": f"test-runner-{child.pid}", "name": "Python test runner", "kind": "process",
                       "pid": child.pid, "parentId": "scripted-developer-agent"}
        child_started = report(kind="process", operation="exec", phase="start", target=test_target,
                               correlation="unit-tests", parent=started, actor=child_actor)
        exit_code = child.wait()
        outcome = "ok" if exit_code == 0 else "error"
        report(kind="process", operation="exit", phase="finish", outcome=outcome, target=test_target,
               correlation="unit-tests", parent=child_started, actor=child_actor,
               evidence={"exitCode": str(exit_code)})
    report(kind="tool", operation="run-tests", phase="finish", outcome=outcome, target=test_target,
           correlation="unit-tests", parent=started, evidence={"exitCode": str(exit_code)})
    if exit_code != 0:
        raise RuntimeError(f"demo tests exited with {exit_code}")
    time.sleep(pace)

    request("/denied", service_port, report)
    time.sleep(pace)
    service_status = request("/allowed", service_port, report)
    time.sleep(pace)

    receipt = output / "receipt.json"
    receipt.write_text(json.dumps({"service_status": service_status, "tests": "passed"},
                                  separators=(",", ":")) + "\n")
    report(kind="file", operation="write", phase="instant", outcome="ok", target=file_target(receipt))
    time.sleep(pace)


def make_thumbnail(data):
    magic, dimensions, maximum, pixels = data.split(b"\n", 3)
    width, height = map(int, dimensions.split())
    if magic != b"P6" or maximum != b"255" or min(width, height) <= 0 or len(pixels) != width * height * 3:
        raise ValueError("expected a binary 8-bit RGB PPM input")
    scale = max(1, (max(width, height) + 7) // 8)
    thumb_width = (width + scale - 1) // scale
    thumb_height = (height + scale - 1) // scale
    scanlines = bytearray()
    for y in range(0, height, scale):
        scanlines.append(0)  # PNG scanline filter: none
        for x in range(0, width, scale):
            start = (y * width + x) * 3
            scanlines.extend(pixels[start:start + 3])
    return thumb_width, thumb_height, scanlines


def write_png(path, width, height, scanlines):
    def chunk(kind, payload):
        return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload))

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) +
                     chunk(b"IDAT", zlib.compress(scanlines)) + chunk(b"IEND", b""))


def worker(output, report, pace=0):
    source = output / "photo.ppm"
    data = source.read_bytes()
    report(kind="file", operation="read", phase="instant", outcome="ok", target=file_target(source))
    time.sleep(pace)
    target = {"kind": "tool", "name": "RGB thumbnail"}
    started = report(kind="tool", operation="resize", phase="start", target=target, correlation="thumbnail")
    time.sleep(pace)
    width, height, scanlines = make_thumbnail(data)
    report(kind="tool", operation="resize", phase="finish", target=target, correlation="thumbnail",
           parent=started, outcome="ok", evidence={"result": f"{width}x{height} RGB"})
    time.sleep(pace)
    thumb = output / "thumbnail.png"
    write_png(thumb, width, height, scanlines)
    report(kind="file", operation="write", phase="instant", outcome="ok", target=file_target(thumb))
    time.sleep(pace)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("scenario", choices=["agent", "worker"])
    parser.add_argument("--run", required=True)
    parser.add_argument("--sandbox", required=True)
    parser.add_argument("--collector-port", type=int, required=True)
    parser.add_argument("--service-port", type=int)
    parser.add_argument("--pace", type=float, default=0.8)
    args = parser.parse_args()
    report = Reporter(args)
    output = Path("/output")
    if args.scenario == "agent":
        agent(output, args.service_port, report, args.pace)
    else:
        worker(output, report, args.pace)


if __name__ == "__main__":
    main()

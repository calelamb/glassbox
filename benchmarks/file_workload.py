"""File-heavy build and verification in the benchmark's dedicated Docker container."""

import argparse
import ctypes
from datetime import datetime, timezone
import http.client
import json
import marshal
from pathlib import Path
import py_compile
import time


def enable_trace(pid):
    # Allow this process to be traced by the benchmark recorder and its strace child.
    # Linux's PR_SET_PTRACER expects a PID visible in this process's PID namespace.
    libc = ctypes.CDLL(None, use_errno=True)
    error = libc.prctl(0x59616d61, ctypes.c_ulong(pid), 0, 0, 0)
    return ctypes.get_errno() if error else 0


def build(workspace, files, rounds, report):
    expected = files * (files - 1) // 2
    for iteration in range(rounds):
        folder = workspace / f"build-{iteration}"
        folder.mkdir()
        report(iteration, "write-and-compile", "start")
        for index in range(files):
            source = folder / f"unit{index}.py"
            source.write_text(f"def value():\n    return {index}\n")
            py_compile.compile(str(source), str(source.with_suffix(".pyc")), doraise=True)
        report(iteration, "write-and-compile", "finish")
        report(iteration, "verify", "start")
        actual = 0
        for product in folder.glob("*.pyc"):
            scope = {}
            exec(marshal.loads(product.read_bytes()[16:]), scope)
            actual += scope["value"]()
        if actual != expected:
            raise RuntimeError(f"expected build checksum {expected}, got {actual}")
        report(iteration, "verify", "finish")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--files", type=int, required=True)
    parser.add_argument("--rounds", type=int, required=True)
    parser.add_argument("--tracer", type=int)
    args = parser.parse_args()
    workspace = Path("/workspace")
    trace_errno = enable_trace(args.tracer) if args.tracer else None
    (workspace / "ready").write_text(json.dumps({"tracePermissionErrno": trace_errno}))
    switch = workspace / "begin"
    while not switch.exists():
        time.sleep(0.02)
    config = json.loads(switch.read_text())
    connection = (http.client.HTTPConnection("127.0.0.1", config["port"], timeout=5)
                  if config else None)

    def report(iteration, operation, phase):
        if connection is None:
            return
        correlation = f"build-{iteration}-{operation}"
        event = {
            "version": 1, "id": f"{correlation}-{phase}", "runId": config["run"],
            "sandboxId": config["sandbox"], "ts": datetime.now(timezone.utc).isoformat(),
            "actor": {"id": "file-build-worker", "name": "Build and test worker", "kind": "worker"},
            "kind": "tool", "operation": operation, "phase": phase, "source": "benchmark.file-workload",
            "correlationId": correlation, "target": {"kind": "tool", "name": "Python bytecode build"},
            "evidence": {"detail": "Benchmark workload"},
        }
        connection.request("POST", "/api/events", json.dumps(event), {"Content-Type": "application/json"})
        reply = connection.getresponse()
        reply.read()
        if reply.status // 100 != 2:
            raise RuntimeError(f"recorder returned {reply.status}")

    began = time.monotonic()
    try:
        build(workspace, args.files, args.rounds, report)
    finally:
        if connection is not None:
            connection.close()
    print(json.dumps({"wallSec": time.monotonic() - began,
                      "filesCompiledAndVerified": args.files * args.rounds}), flush=True)


if __name__ == "__main__":
    main()

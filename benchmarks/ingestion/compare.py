#!/usr/bin/env python3
"""Compare two stripped executables using the same deterministic JSONL file."""
import argparse
import json
import os
from pathlib import Path
import statistics
import subprocess
import tempfile
import time


def write_trace(trace, count):
    operations = [
        ("file", "read", "file", "start", "unknown"),
        ("process", "exec", "process", "finish", "ok"),
        ("network", "request", "endpoint", "start", "unknown"),
        ("policy", "deny", "endpoint", "instant", "denied"),
        ("network", "response", "endpoint", "finish", "ok"),
    ]
    for index in range(count):
        kind, operation, target, phase, outcome = operations[index % len(operations)]
        actor = index % 24
        endpoint = target == "endpoint"
        event = {
            "version": 1,
            "id": f"event-{index}",
            "runId": "workspace-build",
            "sandboxId": "docker:5efa1aedc606b50ebf9cad6f89c33fba1",
            "ts": "2026-12-04T19:58:09.123456789Z",
            "actor": {"id": f"worker-{actor}", "name": f"Worker {actor}", "kind": "worker", "pid": 100 + actor},
            "kind": kind,
            "operation": operation,
            "phase": phase,
            "target": {"kind": target, "name": "/report" if endpoint else "report \"snapshot\"", "path": "/report" if endpoint else f"/workspace/src/item-{index % 500}.go", "line": 0 if endpoint else 10, "host": "127.0.0.1" if endpoint else "", "port": 7338 if endpoint else 0},
            "outcome": outcome,
            "source": "structured-app",
            "correlationId": f"work-{index // 5}",
            "evidence": {"method": "GET", "status": "200"} if endpoint else {"state": "completed", "workspace": "/workspace"},
        }
        trace.write((json.dumps(event, separators=(",", ":")) + "\n").encode())


def timed(binary, input_file):
    input_file.seek(0)
    began = time.perf_counter()
    output = subprocess.check_output([binary], stdin=input_file).decode().strip()
    return time.perf_counter() - began, output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("go")
    parser.add_argument("rust")
    parser.add_argument("--rows", type=int, default=250_000)
    parser.add_argument("--rounds", type=int, default=5)
    args = parser.parse_args()
    with tempfile.TemporaryFile() as trace, open(os.devnull, "rb") as empty:
        write_trace(trace, args.rows)
        trace.flush()
        print(f"Trace: {args.rows:,} events, {trace.tell():,} bytes")
        binaries = {"Go": args.go, "Rust": args.rust}
        result = {label: [] for label in binaries}
        expected = None
        for index in range(args.rounds):
            order = list(binaries) if index % 2 == 0 else list(reversed(binaries))
            for label in order:
                elapsed, output = timed(binaries[label], trace)
                expected = output if expected is None else expected
                if output != expected or int(output.split()[0]) != args.rows:
                    raise RuntimeError(f"{label} processed a different trace: {output} vs {expected}")
                result[label].append(elapsed)
        print(f"Matched count and checksum: {expected}")
        for label, binary in binaries.items():
            startup = statistics.median(timed(binary, empty)[0] for _ in range(21))
            median = statistics.median(result[label])
            runs = ", ".join(f"{seconds * 1000:.1f}" for seconds in result[label])
            print(f"{label}: {Path(binary).stat().st_size:,} B, {startup * 1000:.2f} ms subprocess startup, "
                  f"{args.rows / median:,.0f} events/s median, runs in ms [{runs}]")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Measure Glassbox on Linux with Docker and a local, isolated recorder."""

import argparse
import contextlib
from collections import Counter
from datetime import datetime, timezone
import http.client
import json
import os
from pathlib import Path
import platform
import selectors
import socket
import statistics
import subprocess
import tempfile
import threading
import time
from urllib.parse import urlencode


HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
IMAGE = "python@sha256:c5ba3deef00c7758561a0f03c26f44f10589263d40e732b8748e0d1f38f6dd89"
HZ = os.sysconf("SC_CLK_TCK")


def read_proc(pid):
    tail = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[-1].split()
    status = Path(f"/proc/{pid}/status").read_text().splitlines()
    rss = next(int(row.split()[1]) for row in status if row.startswith("VmRSS:"))
    return int(tail[11]) / HZ + int(tail[12]) / HZ, rss * 1024


def request(port, endpoint, payload=None, connection=None):
    conn = connection or http.client.HTTPConnection("127.0.0.1", port, timeout=8)
    try:
        conn.request("GET" if payload is None else "POST", endpoint, payload,
                     {"Content-Type": "application/json"})
        response = conn.getresponse()
        result = response.read()
        if response.status // 100 != 2:
            raise RuntimeError(f"{endpoint}: HTTP {response.status} {result.decode()}")
        return json.loads(result)
    finally:
        if connection is None:
            conn.close()


def wait_for(check, timeout, description):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(0.03)
    raise RuntimeError(f"timed out waiting for {description}")


class Recorder:
    def __init__(self, cli, work, assets=None):
        self.cli = cli
        self.assets = assets
        self.state = work / "state"
        self.log = work / "recorder.log"

    def __enter__(self):
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            self.port = probe.getsockname()[1]
        self.url = f"http://127.0.0.1:{self.port}"
        self.state.mkdir()
        with self.log.open("wb") as log:
            serve = [self.cli, "serve", "--listen", f"127.0.0.1:{self.port}", "--state",
                     str(self.state), "--events", "120000", "--journal-mib", "128"]
            if self.assets is not None:
                serve.extend(["--assets", str(self.assets)])
            self.process = subprocess.Popen(serve, stdout=log, stderr=log)

        def healthy():
            if self.process.poll() is not None:
                raise RuntimeError(f"recorder exited early:\n{self.log.read_text()}")
            try:
                request(self.port, "/api/runs")
            except OSError:
                return False
            return True

        try:
            wait_for(healthy, 10, "the recorder")
        except BaseException:
            self.__exit__(None, None, None)
            raise
        return self

    def __exit__(self, *_):
        if self.process.poll() is None:
            self.process.terminate()
        try:
            self.process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
            raise

    def command(self, *args, check=True):
        return subprocess.run([self.cli, *args], env=os.environ | {"GLASSBOX_URL": self.url},
                              capture_output=True, text=True, check=check, timeout=15)

    def run(self, run_id):
        return next((run for run in request(self.port, "/api/runs") if run["id"] == run_id), None)

    def events(self, run_id, after=0):
        query = urlencode({"run": run_id, "limit": 1000, "after": after})
        return request(self.port, f"/api/events?{query}")["events"]

    def bytes(self):
        return sum(path.stat().st_size for path in self.state.rglob("*") if path.is_file())


class CollectorMeasure:
    def __init__(self, recorder):
        self.recorder = recorder
        self.stop = threading.Event()
        self.peak = 0

    def sample(self):
        while not self.stop.wait(0.05):
            self.peak = max(self.peak, read_proc(self.recorder.process.pid)[1])

    def __enter__(self):
        self.started = time.monotonic()
        self.cpu, self.peak = read_proc(self.recorder.process.pid)
        self.thread = threading.Thread(target=self.sample)
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.stop.set()
        self.thread.join()
        used, latest = read_proc(self.recorder.process.pid)
        elapsed = time.monotonic() - self.started
        self.result = {
            "collectorCpuSec": round(used - self.cpu, 4),
            "collectorCpuPctOneCore": round((used - self.cpu) / elapsed * 100, 2),
            "collectorPeakRssBytes": max(self.peak, latest),
            "collectorMeasureSec": round(elapsed, 4),
        }


class Browser:
    def __init__(self, url):
        self.process = subprocess.Popen(["node", str(HERE / "browser.mjs"), url],
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE)

    def read(self):
        with selectors.DefaultSelector() as poller:
            poller.register(self.process.stdout, selectors.EVENT_READ)
            if not poller.select(timeout=45):
                raise RuntimeError("timed out waiting for sidebar-sized viewer probe")
        response = self.process.stdout.readline()
        if not response:
            raise RuntimeError("viewer probe exited without a response")
        return json.loads(response)

    def __enter__(self):
        try:
            self.read()
        except BaseException:
            self.__exit__(None, None, None)
            raise
        return self

    def __exit__(self, *_):
        self.process.stdin.close()
        try:
            self.process.wait(timeout=8)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()

    def command(self, label):
        self.process.stdin.write(f"{label}\n".encode())
        self.process.stdin.flush()
        return self.read()


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True, timeout=180).strip()


def inspect_run(recorder, run_id):
    run = recorder.run(run_id)
    return {
        "retainedEvents": run["retained"],
        "retentionDropped": run["dropped"],
        "sourceDropped": sum(source.get("dropped", 0) for source in run["sources"]),
        "sources": [{"name": source["name"], "dropped": source.get("dropped", 0)} for source in run["sources"]],
    }


def record_size_after_close(recorder, metrics):
    with recorder.log.open() as log:
        errors = [line.strip() for line in log if "journal stopped" in line]
    metrics["journalBytes"] = recorder.bytes()
    metrics["journalErrors"] = errors
    written = Counter()
    for path in recorder.state.rglob("*"):
        if path.is_file() and (".jsonl" in path.name or ".ndjson" in path.name):
            with path.open("rb") as journal:
                for line in journal:
                    if line.endswith(b"\n"):
                        written[json.loads(line)["source"]] += 1
    metrics["journalEvents"] = written.total()
    metrics["journalEventsBySource"] = dict(written)


def file_trial(args, workspace, variant):
    run_id = f"benchmark-{variant}"
    data = workspace / "workload"
    data.mkdir()
    recorder_context = (Recorder(args.cli, workspace, args.assets) if variant != "off"
                        else contextlib.nullcontext(None))
    with recorder_context as recorder:
        # Only the deep trial shares the host PID namespace. The dedicated workload
        # grants its own ptrace permission to the exact recorder PID before it starts.
        flags = ["--pid", "host"] if variant == "deep" else []
        cmd = ["python", "-B", "/benchmark/file_workload.py", "--files", str(args.files),
               "--rounds", str(args.build_rounds)]
        if variant == "deep":
            cmd += ["--tracer", str(recorder.process.pid)]
        runtime = docker(
            "run", "-d", "--network", "host", "--user", f"{os.getuid()}:{os.getgid()}",
            "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only", *flags,
            "--volume", f"{HERE}:/benchmark:ro", "--volume", f"{data}:/workspace",
            IMAGE, *cmd,
        )
        try:
            def ready():
                path = data / "ready"
                return path.read_text() if path.exists() else None

            setup = json.loads(wait_for(ready, 10, "the file-heavy benchmark container"))
            config = {}
            deep = {}
            if recorder:
                recorder.command("attach", runtime, "--run", run_id)
                run = wait_for(lambda: recorder.run(run_id), 10, "Docker runtime attach")
                config = {"port": recorder.port, "run": run_id, "sandbox": run["sandboxId"]}
            if variant == "deep":
                pid = int(docker("inspect", "--format", "{{.State.Pid}}", runtime))
                result = recorder.command("deep", "--run", run_id, "--pid", str(pid), "--seconds", "15", check=False)
                deep = {"tracePermissionErrno": setup["tracePermissionErrno"],
                        "traceCommandExit": result.returncode,
                        "traceCommandOutput": (result.stdout + result.stderr).strip()}
                time.sleep(0.2)
            sidebar = (Browser(f"{recorder.url}/?run={run_id}&embedded=1&renderer={args.renderer}") if variant == "sidebar"
                       else contextlib.nullcontext(None))
            measure = CollectorMeasure(recorder) if recorder else contextlib.nullcontext(None)
            with sidebar as page, measure as cost:
                if page:
                    page.command("begin")
                marker = data / "begin.tmp"
                marker.write_text(json.dumps(config))
                marker.rename(data / "begin")
                exit_code = docker("wait", runtime)
                logs = docker("logs", runtime)
                if exit_code != "0":
                    raise RuntimeError(f"file benchmark exited {exit_code}: {logs}")
                metrics = json.loads(logs.splitlines()[-1])
                if page:
                    metrics["viewer"] = page.command("end")
            if recorder:
                docker("rm", "--force", runtime)
                runtime = None

                def closed():
                    run = recorder.run(run_id)
                    after = max(0, run["retained"] + run["dropped"] - 800)
                    tail = recorder.events(run_id, after)
                    return tail if any(event["source"] == "docker.events" and event["operation"] == "stream closed"
                                       for event in tail) else None

                tail = wait_for(closed, 5, "Docker event stream closure")
                metrics.update(cost.result)
                metrics.update(inspect_run(recorder, run_id))
            if deep:
                trace_marks = {event["id"]: event for event in recorder.events(run_id) + tail
                               if event["kind"] == "capture" and event["source"] == "linux.strace"}
                deep["capture"] = [{"operation": event["operation"], "status": event["evidence"]["sourceStatus"]}
                                   for event in sorted(trace_marks.values(), key=lambda item: item["seq"])]
                metrics["deep"] = deep
        finally:
            if runtime:
                docker("rm", "--force", runtime)
    if recorder:
        record_size_after_close(recorder, metrics)
    return metrics


def create_batch(run_id, start, count):
    records = []
    for index in range(start, start + count):
        actor = index % 24
        step = index // 24
        phase = "start" if step % 2 == 0 else "finish"
        group = step // 2
        network = actor % 3 == 0
        if network:
            target = {"kind": "endpoint", "name": "local test service", "path": "/status",
                      "host": "127.0.0.1", "port": 7338}
        else:
            target = {"kind": "file", "name": f"unit-{actor}.py", "path": f"/workspace/unit-{actor}.py"}
        records.append({
            "version": 1, "id": f"burst-{index}", "runId": run_id, "sandboxId": "synthetic-load",
            "ts": "@CLOCK@", "actor": {"id": f"agent-{actor}", "name": f"Agent {actor}", "kind": "agent"},
            "kind": "network" if network else "file",
            "operation": ("request" if phase == "start" else "response") if network else "read",
            "phase": phase, "correlationId": f"span-{actor}-{group}", "outcome": "ok" if phase == "finish" else "unknown",
            "target": target, "source": "benchmark.synthetic",
            "evidence": {"detail": "Synthetic input for ingestion and rendering load"},
        })
    return json.dumps(records, separators=(",", ":")).encode()


def traffic_trial(args, work, rate, seconds, show_viewer):
    run_id = f"synthetic-{rate}"
    batch_size = rate // 100
    batch_data = [create_batch(run_id, i * batch_size, batch_size) for i in range(seconds * 100)]
    with Recorder(args.cli, work, args.assets) as recorder:
        # Create the run before the viewer connects. This seed is counted separately.
        stamp = datetime.now(timezone.utc).isoformat().encode()
        request(recorder.port, "/api/events", create_batch(run_id, -1, 1).replace(b"@CLOCK@", stamp))
        sidebar = (Browser(f"{recorder.url}/?run={run_id}&embedded=1&renderer={args.renderer}") if show_viewer else contextlib.nullcontext(None))
        offered_per_second = [0] * seconds
        acknowledged_per_second = [0] * seconds
        with sidebar as page, CollectorMeasure(recorder) as cost:
            if page:
                page.command("begin")
            began = time.monotonic()
            conn = http.client.HTTPConnection("127.0.0.1", recorder.port, timeout=10)
            try:
                for index, template in enumerate(batch_data):
                    deadline = began + index / 100
                    now = time.monotonic()
                    if now < deadline:
                        time.sleep(deadline - now)
                    offered = int(time.monotonic() - began)
                    if offered < seconds:
                        offered_per_second[offered] += batch_size
                    stamp = datetime.now(timezone.utc).isoformat().encode()
                    reply = request(recorder.port, "/api/events", template.replace(b"@CLOCK@", stamp), conn)
                    if reply.get("accepted") != batch_size:
                        raise RuntimeError(f"collector accepted less than the offered batch: {reply}")
                    acknowledged = int(time.monotonic() - began)
                    if acknowledged < seconds:
                        acknowledged_per_second[acknowledged] += batch_size
            finally:
                conn.close()
            total_time = time.monotonic() - began
            if page:
                time.sleep(0.6)
                viewer = page.command("end")
        results = inspect_run(recorder, run_id) | cost.result
        results.update({"targetEventsPerSec": rate, "targetDurationSec": seconds,
                        "offeredEvents": len(batch_data) * batch_size, "scheduledSendWallSec": total_time,
                        "offeredPerSecond": offered_per_second, "acknowledgedPerSecond": acknowledged_per_second,
                        "offeredAfterTargetWindow": len(batch_data) * batch_size - sum(offered_per_second),
                        "acknowledgedAfterTargetWindow": len(batch_data) * batch_size - sum(acknowledged_per_second),
                        "seedEvents": 1, "actorCount": 24})
        if show_viewer:
            results["viewer"] = viewer
    record_size_after_close(recorder, results)
    return results


def metadata():
    cpu = next((line.partition(":")[2].strip() for line in Path("/proc/cpuinfo").read_text().splitlines()
                if line.startswith("model name")), platform.processor())
    return {"os": platform.platform(), "cpu": cpu, "logicalCpuCount": os.cpu_count(),
            "dockerContext": docker("context", "show"), "python": platform.python_version(),
            "containerImage": IMAGE}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("test", choices=["file", "burst", "viewer", "all"])
    parser.add_argument("--cli", default=os.environ.get("GLASSBOX", str(ROOT / "bin" / "glassbox")))
    parser.add_argument("--output", type=Path, help="save raw results to JSON")
    parser.add_argument("--assets", type=Path, help="override the bundled viewer for development")
    parser.add_argument("--repeat", type=int, default=3, help="file workload repetitions per mode")
    parser.add_argument("--files", type=int, default=3500, help="source files per file workload round")
    parser.add_argument("--build-rounds", type=int, default=4)
    parser.add_argument("--renderer", choices=["three", "canvas"], default="three",
                        help="viewer renderer for sidebar and sustained load measurements")
    parser.add_argument("--seconds", type=int, default=10, help="duration per synthetic traffic test")
    args = parser.parse_args()
    if min(args.repeat, args.files, args.build_rounds, args.seconds) <= 0:
        parser.error("benchmark counts and durations must be positive")
    results = {"host": metadata()}
    with tempfile.TemporaryDirectory(prefix="glassbox-bench-") as directory:
        root = Path(directory)
        if args.test in {"file", "all"}:
            variants = ["off", "headless", "sidebar", "deep"]
            trials = {variant: [] for variant in variants}
            for repetition in range(args.repeat):
                for variant in variants[repetition % len(variants):] + variants[:repetition % len(variants)]:
                    work = root / f"{variant}-{repetition}"
                    work.mkdir()
                    trial = file_trial(args, work, variant)
                    trials[variant].append(trial)
                    print(f"{variant} file test {repetition + 1}: {trial['wallSec']:.3f}s", flush=True)
            baseline = statistics.median(trial["wallSec"] for trial in trials["off"])
            results["fileWorkload"] = {"files": args.files, "rounds": args.build_rounds,
                                       "runs": trials, "medianSlowdownPercent": {
                variant: (statistics.median(trial["wallSec"] for trial in runs) / baseline - 1) * 100
                for variant, runs in trials.items()
            }}
        for name, rate in [("burst", 10_000), ("viewer", 1_000)]:
            if args.test in {name, "all"}:
                work = root / name
                work.mkdir()
                results[name] = traffic_trial(args, work, rate, args.seconds, name == "viewer")
    encoded = json.dumps(results, indent=2, sort_keys=True) + "\n"
    if args.output:
        args.output.write_text(encoded)
    else:
        print(encoded, end="")


if __name__ == "__main__":
    main()

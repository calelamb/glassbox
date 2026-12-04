# Capture and permissions

| Environment / source | Available capture | Verification |
| --- | --- | --- |
| Linux Docker Engine | Lifecycle and exec records, sandbox identity, mounts, and sampled process snapshots. Optional sampled CPU, memory and PIDs via Docker stats. | Local Docker Engine 29.8.1 on Linux x86-64 |
| Docker Desktop | Lifecycle, exec and mounts through the selected context. Process and metric availability depend on the daemon. VM host PIDs are meaningful only inside that VM. | Live Desktop verification pending |
| Remote Docker | Selected context provides lifecycle, exec and mounts. The daemon's process IDs refer to its host. Run a recorder near the process if OS tracing is needed. | Remote Engine verification pending |
| Kubernetes | Namespace-scoped regular pod containers and sampled container states, runtime IDs and restart counts. Pod UID is stable through container restarts. A replacement pod has a different UID. | Live namespace and restart test on K3s v1.34.2+k3s1 |
| Application / host hooks | Reported tool, file, request, worker and policy metadata supplied by instrumented sources. | Local application workloads and documented host payload tests |
| Linux deep capture | A bounded window of selected process syscalls. Includes open/stat and selected file changes, process operations and socket connect metadata. | Dedicated local process with explicit ptrace permission |

Docker requires access to the active client context. Kubernetes requires `get` and `list` access to pods in the chosen namespace and a configured `kubectl`. Glassbox stores selected metadata from runtime results. The companion renderer neither needs nor receives container credentials.

Docker process snapshots default to every three seconds. Use `--process-interval 0` for lifecycle-only Docker capture, or `--metrics-interval 5s` for metrics. Short-lived ordinary processes can fall between snapshots. Docker exec activity is independently reported by Docker. Reopens of the Docker stream re-read a bounded recent history and mark interruptions. Missing data can remain after a reconnect.

## Scoped tracing

```sh
glassbox deep --run RUN --pid HOST_PID --seconds 10
```

Install `strace` on the recorder host. Select a process whose owner or security configuration permits this recorder to attach. Glassbox marks the beginning when the tracer confirms it has attached, and records the end, refusal or interruption. The recorder leaves machine-wide ptrace settings alone. The capture is restricted to the selected host PID and to metadata for the listed syscalls. The user supplies the PID, so confirm it corresponds to the intended run. The tracer reads no file contents or socket payloads. It can substantially slow a syscall-heavy process. Check the [deep-capture measurements](../benchmarks/README.md) before enabling it during a timing-sensitive workload.

## Privacy and retention

The loopback server rejects non-loopback hosts and browser-origin writes. Runtime attach, deep capture, detach and recording import require the current recorder's private control credential. The CLI finds it automatically for the recorder user. The read and metadata intake APIs are available to local processes sharing the loopback port. Keep the recorder on a trusted user machine. Use a private SSH port forward for remote viewing. The native TUI works in a terminal on the recorder host.

Default capture keeps identifiers, operations, and safe selected evidence fields. It omits raw command arguments, agent prompts and responses, environment values, file contents and network payloads. URL credentials, queries and fragments are stripped from endpoint names. Known secret formats and credential-shaped strings are redacted before store and export. Paths and other metadata can themselves be sensitive. Collectors should supply only the intended metadata. Glassbox v0.1 has no payload-capture mode.

Journal segment rotation caps disk use. Recent events remain queryable while the journal is written in batches. The journal is synchronized at graceful shutdown. Under disk saturation or sudden termination, journal data can lag the in-memory stream. Application and hook senders must be configured for the intended run and may drop events when the recorder is unavailable. A confidence claim should point to a source that actually reported it.

# Glassbox v0.1 verification

| Check | Evidence from the development host |
| --- | --- |
| Docker, Chromium, native terminal | A real Docker exec produced one evidence record that opened directly in the bundled companion and a native TUI under a PTY. The container stayed running and another exec was captured after both viewers closed. The original record survived a recorder restart and imported into a replay run. Run `scripts/smoke-docker.sh`. |
| Scripted agent | Docker lifecycle, task read, test child process, policy rejection, allowed local HTTP request and saved receipt were observed. The receiver saw only the allowed route. The fake authorization value stayed out of live evidence and export. The policy event reopened after container removal. |
| Ordinary worker | File read, resize and a valid 8 × 6 RGB PNG write ran in Docker. The exact write record reopened through the Canvas companion. |
| Kubernetes | A temporary K3s v1.34.2+k3s1 cluster verified namespace-scoped discovery and pod attachment. The second container instance kept the run and pod UID, and reported a new runtime container ID, actor ID and incremented restart count. Run `scripts/smoke-kubernetes.sh` against a configured disposable test context. |
| Browser interaction | Chromium tests cover a 300 px viewport, detail transitions, deterministic stepping, pinning, generation resets and idle draw cessation. |
| Host packages | VS Code installed the VSIX and carried a selected event into the expanded view. Isolated Codex, Claude Code and Antigravity CLI installations and synthetic hook payloads exercised their packaging and adapters. See the [host matrix](../integrations/README.md). |
| Performance | Ten seconds at the 10,000 events/s burst rate, the sustained 1,000 events/s sidebar path, and repeated off/headless/sidebar/deep file-heavy trials. See the [measured results](../benchmarks/RESULTS.md). |

Live tests on Docker Desktop, a remote Docker daemon, Cursor IDE, Codex Desktop and signed-in model sessions are pending. Windows, macOS binaries and end-to-end SSH editor remoting are also pending. A Kubernetes pod status adapter currently reports regular containers and runtime status snapshots. Init-container and native sidecar telemetry, system-level capture inside Kubernetes, and uninstrumented HTTP or file activity outside a supported deep capture are outside this release's visibility.

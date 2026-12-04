# Glassbox

Glassbox is a local, real-time inspector for what an agent or ordinary process is doing inside a sandbox.

https://github.com/user-attachments/assets/47fa135c-39a6-4450-ac76-1d9cf42670ac

*In this 25-second VS Code demo, local policy blocks `/denied` at 0:09. At 0:13 the agent receives HTTP 200 from `/allowed`.*

The companion opens at Glance, with an isometric enclosure and a history. Zoom through Activity, Causality and Evidence while keeping the same selected event. The recorder runs independently of the browser, editor and terminal.

## Watch a real container

Download the Linux x86-64 archive from [GitHub Releases](https://github.com/calelamb/glassbox/releases), extract it and put `glassbox` on your PATH. From a clean checkout, build the same standalone executable with Go 1.23+, Node 22.12+ and npm.

```sh
make build
./bin/glassbox serve
```

In a second terminal with access to the local Docker Engine:

```sh
container=$(docker run -d --rm alpine sh -c 'sleep 120')
run=$(./bin/glassbox attach "$container")
./bin/glassbox open "$run"
docker exec "$container" true
```

Select a Docker exec event to see the captured record. The matching event is available over SSH in the native terminal inspector.

```sh
./bin/glassbox tui "$run"              # Enter opens evidence, q exits
./bin/glassbox follow "$run" --json    # JSONL, with --after SEQ for reconnect
./bin/glassbox record "$run" run.jsonl
./bin/glassbox replay run.jsonl
docker stop "$container"
```

To open an exact moment, use `glassbox event RUN EVENT`, `glassbox tui RUN EVENT` or `glassbox open RUN EVENT`. Press Space to pause, step or scrub through history, and use **Live** to return to the tail. A pinned event freezes the inspection cursor while capture continues. The companion URL carries the run, event and observation timestamp.

## Walkthroughs

With the Glassbox VS Code extension 0.1.1 or newer installed, launch a fresh agent run in the sidebar from this checkout.

```sh
./scripts/demo-vscode.py
```

The launcher opens Glance before the agent attempts `/denied` and `/allowed`. It starts the local recorder if needed. See the [VS Code demo setup](demos/README.md#watch-in-vs-code) for installation and timing options.

Run the recorder first. These demos use a digest-pinned Docker image and actual operations. The agent is a deterministic, instrumented script. The worker produces a PNG thumbnail.

```sh
python3 demos/run.py agent --lead-in 8
python3 demos/run.py worker --lead-in 8
```

Each command prints the exact companion and terminal links for its selected event and saves a recording after removing its source container. The agent exercises a real local policy decision and a successful HTTP call. See [demo requirements and replay steps](demos/README.md).

## Hosts and capture

- **VS Code** has an ambient Activity Bar view and an expanded inspector. Install `glassbox.vsix` from the release. Changes to the selected event carry across both views and into the companion.
- **Codex, Claude Code and Antigravity** have packaged metadata hooks and a companion command. **Cursor** can use the shared VSIX in supported IDE builds or open the companion from the terminal. See the [host installation and verification matrix](integrations/README.md).
- **Docker** uses the local client context or `--context NAME`. **Kubernetes** uses the selected kubectl context and namespace. For example, `glassbox kube containers -n dev` and `glassbox kube attach POD -n dev -c CONTAINER`. See [platform coverage and permissions](docs/CAPTURE.md).
- **Application instrumentation** can post one event or a bounded batch to the loopback daemon. The [event protocol](docs/PROTOCOL.md) explains correlation, policy, timestamps, source coverage and recording.

`glassbox serve` binds to loopback, stores sanitized metadata under the local XDG state directory and rotates its journal. The default retains up to 24,000 events per run across eight runs with a 64 MiB journal. Use `--state :memory:` for an ephemeral session. Each source controls how much it observes. Expanding the UI adds zero collection.

## Build and verification

```sh
make test
npm --prefix viewer exec -- playwright install chromium
make test-browser
make build
scripts/smoke-docker.sh
```

Use `make install` for a local build or `make release` for installable archives. See the [architecture decision](docs/ARCHITECTURE.md), [benchmarks](benchmarks/README.md), and [verified cases and gaps](docs/VERIFICATION.md). Glassbox is licensed under the [MIT License](LICENSE).

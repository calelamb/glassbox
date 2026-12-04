# Docker acceptance runs

## Watch in VS Code

With the Glassbox CLI, VS Code CLI, Python 3, and local Linux Docker available,
install the extension from this checkout once and launch a fresh run:

```sh
integrations/package.sh dist
code --install-extension dist/glassbox.vsix --force
./scripts/demo-vscode.py
```

After an extension upgrade, reload any open VS Code window before launching.
The launcher starts the local recorder if needed, opens Glance on the new run,
and gives you eight seconds before the agent starts. On first use VS Code may
ask you to open the extension link. Choose **Open**. Each major step is spaced
3.5 seconds apart, including the denied request and the successful one.
Set `--lead-in 20` for more startup time or `--pace 5` to slow the workload.
The recorder keeps running so you can inspect the resulting receipt and events.

## Run from the terminal

Start the recorder with `./bin/glassbox serve` on a local Linux Docker host. The
demos require Python 3 on the host and pull a digest-pinned Python image on
first use. From the repository root in a second terminal, run either scenario.

```sh
python3 demos/run.py agent --run first-agent --lead-in 8
python3 demos/run.py worker --run first-worker --lead-in 8
```

During the lead-in, select the run in the Glassbox sidebar or run
`./bin/glassbox open first-agent` or `./bin/glassbox open first-worker` in another
terminal. The runner prints the artifacts directory and the exact `open`
and `tui` commands for reopening the same selected event. Omit `--run` for a
fresh generated ID. Use `--output` to place the artifacts in an empty directory
you choose.

The **scripted developer agent** reads a task file, runs Python unit tests in a
child process, checks two request attempts against its in-process local test
policy, and writes `receipt.json`. The policy reports its decision before
creating the HTTP connection. The local test service sees precisely one request,
to `/allowed`, which returns HTTP 200. Evidence for the denied `/denied` attempt
comes from the policy that took the decision before opening transport. The run uses deterministic
orchestration and real file, process, policy, HTTP, and write operations.

The **ordinary worker** reads a generated RGB image, samples it down to an
8-by-6-pixel thumbnail and writes a valid `thumbnail.png`. Both workloads
combine actual Docker lifecycle evidence with metadata emitted by the
workload. The runner checks these records, checks the outputs and removes its
container before saving the recording. The test service and recorder listen on
host loopback. The dedicated demo containers use Linux host networking to reach
them.

To replay into an independent recorder after the first run, use a different
loopback port and an empty in-memory store. Substitute the path printed by
the runner, then use the replay run ID and the same event ID.

```sh
./bin/glassbox serve --listen 127.0.0.1:7338 --state :memory:
```

```sh
export GLASSBOX_URL=http://127.0.0.1:7338
./bin/glassbox replay /path/to/recording.jsonl
./bin/glassbox open "<replay-run-id>" "<event-id>"
./bin/glassbox tui "<replay-run-id>" "<event-id>"
```

The agent sends a deliberately fake authorization credential in its test-tool
metadata. The runner checks for its absence in the live record and the
export. Run the fixture behavior tests with
`PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s demos`.

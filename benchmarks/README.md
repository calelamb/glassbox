# Glassbox benchmarks

See the [measured results](RESULTS.md) and [raw trial data](results.json).

Run these on a Linux host with local Docker, Python 3, the Node version
required by the viewer and a built Glassbox CLI. Build the bundled viewer and install its browser
dependency before the sidebar tests.

```sh
make build
npm --prefix viewer exec -- playwright install chromium
python3 benchmarks/run.py all --repeat 5 --output /tmp/glassbox-bench.json
```

Run `benchmarks/run.py` with `file`, `burst`, or `viewer` to isolate a
measurement. Set `GLASSBOX` or use `--cli` to choose a binary. Set `CHROME` to
use a specific Chrome or Chromium executable with the viewer's Playwright
dependency. Use `--renderer canvas` for the 2D comparison. An unpackaged
development build can use `--assets viewer/dist`.

The file-heavy workload creates thousands of short Python source files in
Docker, compiles them to bytecode and verifies a checksum over every compiled
file. The modes are recorder off, default headless capture, capture with the
360-by-640 companion visible and scoped deep capture. The deep trial grants
ptrace permission on the dedicated benchmark process to the recorder's
process tree. It uses a host PID namespace for that container so the process
can identify the recorder PID. The runner leaves host ptrace settings in place.

The two synthetic tests submit interleaved file and HTTP spans from 24
simulated actor identities. The burst targets 10,000 events/s for ten
seconds. The sustained viewer test targets 1,000 events/s. Measurements
include counts offered and acknowledged in each elapsed second and within
the target window, along with retention and journal counts. The synthetic
and file benchmarks configure 120,000 retained events per run and a 128 MiB
journal to have room for the full burst.

Wall time for the file workload comes from the process inside the container.
Recorder CPU and RSS come from `/proc`. CPU percentage is relative to one
logical core and covers the recorder process. Journal size and line count are
read after graceful recorder shutdown, while the retained counts come from
the live API.

The browser test timestamps events as they are submitted. Its JavaScript
listener reports source-event and recorder-receipt latency at the viewer's
paint marker and also captures animation frame intervals and the synchronous
render-call duration. The viewport models a sidebar in headless Chromium.

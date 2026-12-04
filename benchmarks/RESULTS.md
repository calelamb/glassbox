# Glassbox benchmark results

Measured on Ubuntu 24.04.5 LTS, Linux 7.0.0-44-generic, an Intel Core
i5-12600K with 16 logical CPUs, and the local Docker Engine. Glassbox
0.1.0 served the companion embedded in the stripped release binary. The viewer measurements used headless
Chromium 159.0.8154.6 at 360 × 640. The commands and measurement definitions
are in [benchmarks/README.md](README.md), with per-trial counters in
[results.json](results.json). The [Go and Rust comparison](ingestion/README.md)
reports the separately measured parser prototype.

## File-heavy Docker build

Each repeat created, compiled and verified 14,000 Python source files in
four rounds of 3,500. The recorder used default Docker polling and
received 16 structured stage events per recorded run. The test rotated
mode order across repeats. Capture journal size, retained count and peak
recorder RSS are shown after summarizing five samples per mode.

| Mode | Wall time repeats (s) | Median (s) | Change from off | Recorder CPU seconds, median | Recorder RSS, maximum | Journal, median | Retained events |
|---|---|---:|---:|---:|---:|---:|---:|
| Off | 2.117, 2.089, 1.939, 1.962, 2.040 | 2.040 | — | — | — | — | — |
| Headless | 2.031, 2.202, 2.033, 2.182, 2.094 | 2.094 | +2.64% | 0.00 | 12.20 MiB | 14.73 KiB | 26 |
| Sidebar | 2.156, 2.092, 2.102, 2.274, 2.161 | 2.156 | +5.67% | 0.01 | 13.27 MiB | 14.76 KiB | 26–27 |
| Deep | 8.232, 8.288, 8.111, 8.010, 8.358 | 8.232 | +303.51% | 6.67 | 128.99 MiB | 38.63 MiB | 70,040 |

The default headless median exceeded the ≤2% slowdown target by 0.64
percentage points. Individual runs spanned 2.031–2.202 s, and median
recorder CPU was below the 10 ms sampling resolution. The clock captures
both Docker polling and structured HTTP reporting, along with variation
in the underlying build and file I/O. The measured wall-time change
also varied across repetitions.

All deep trials showed tracer begin and end markers. Each retained 70,014
records from the Linux tracing source. The CPU counters cover the Glassbox
process and the wall-time delta includes the workload's tracing cost.
All recorded file trials reported zero source or retention drops, and the
journal counts matched the retained counts.

## Synthetic load

A paced producer submitted 24 overlapping actor timelines as batches
over the loopback HTTP API. The burst acknowledged 10,000 events in each
of ten consecutive one-second buckets. All 100,000 traffic events
and one setup event were retained and journaled, with zero reported
source or retention drops and no journal errors. The collector consumed
4.94 CPU-seconds (49.43% of one logical core on average), peaked at
243.46 MiB RSS, and wrote 51.61 MiB. The benchmark configured 120,000
in-memory slots and a 128 MiB rotating journal to retain the whole run.

Both viewers acknowledged 1,000 events in each of ten one-second buckets.
Each produced all 10,000 expected paint markers and recorded every event
plus the setup event. The numbers below use the observed timestamp at the
producer and the paint marker in the viewer.

| Renderer | Event-to-paint p50 / p95 / max | Synchronous draw cost p95 | Draw interval p50 / p95 / max | Recorder CPU | Recorder peak RSS | Journal |
|---|---:|---:|---:|---:|---:|---:|
| Three.js | 65 / 108 / 119 ms | 6.3 ms | 33.3 / 38.6 / 43.0 ms | 0.96 s | 36.77 MiB | 5.12 MiB |
| Canvas | 64 / 105 / 118 ms | 0.8 ms | 33.3 / 34.9 / 40.5 ms | 0.94 s | 36.83 MiB | 5.12 MiB |

Both paths met the 250 ms p95 event-to-paint target. Median draw cadence
was about 30 fps in both. The p95 draw intervals exceeded a 33.3 ms frame
budget, with smoother cadence on Canvas in this headless run. The
paint marker measures the viewer's draw submission and the recorded draw
interval measures scene updates.

# Go and Rust ingestion spike

Run from the repository root. Python generates a shared deterministic JSONL
trace with 24 actors, a mix of file, process, network and policy operations,
correlations, escaped text and per-event evidence. Both programs decode each
line into owned typed structures and validate identity and version. The
checksum covers the decoded fields. The runs include JSON framing and parsing
plus process startup and file reads.

```sh
bench_dir=$(mktemp -d)
go build -trimpath -ldflags='-s -w' -o "$bench_dir/go" ./benchmarks/ingestion/main.go
CARGO_TARGET_DIR="$bench_dir/rust" cargo build --locked --release \
  --manifest-path benchmarks/ingestion/rust/Cargo.toml
python3 benchmarks/ingestion/compare.py "$bench_dir/go" \
  "$bench_dir/rust/release/glassbox-ingestion-benchmark"
```

The 250,000-event trace contained 127,153,000 bytes. Both decoders returned
250,000 events and checksum 1,186,477,936. Startup is the median of 21
empty-input subprocess invocations, including startup and exit. Throughput is
the median of five alternating runs.

| Implementation | Median events/s | Median startup | Stripped binary |
|---|---:|---:|---:|
| Go 1.27.1 with encoding/json | 273,312 | 1.09 ms | 2,580,640 B |
| Rust 1.98.1 with Serde | 836,068 | 0.67 ms | 505,512 B |

Rust has more raw parsing headroom and a smaller binary. The Go decoder alone
processed 27 times the 10,000 events/s target. The project chose Go for the
single-executable distribution and existing runtime and HTTP libraries.
The end-to-end benchmark includes ingestion, sanitization, storage and viewer
cost.

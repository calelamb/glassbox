# Architecture decision

## Decision

Use Go for the recorder, runtime connectors and CLI. Use tcell for the terminal client, TypeScript and Three.js for the orthographic companion and its editor views. Use the HTML Canvas renderer when WebGL is unavailable, or select it with `?renderer=canvas`. Embed the viewer bundle in the CLI. The Docker and Kubernetes clients handle runtime context and credentials in the recorder process. Renderer traffic stays on the read side of the loopback API.

The recorder assigns a run-scoped sequence number independent of observation time. In-memory rings serve paging and snapshots under a short lock. A bounded batch queue separates journal writes from intake. Runtime subscriptions, API consumers and the journal have independent lifetimes and pacing. Browser scene updates run on event changes and while visible animations are active. The terminal redraws on new input, events or a replay step.

## Time-boxed collector comparison

Both prototypes decoded the same typed event fields from 250,000 version 1 JSONL rows. They reported the same row count and checksum. Figures are medians of five alternating processes on the same Linux x86-64 development host. The Rust build used Serde. The numbers measure parsing and a metadata checksum in isolation.

| Candidate | Rows per second | Empty process startup | Stripped executable |
| --- | ---: | ---: | ---: |
| Go 1.27.1 | 273,312 | 1.09 ms | 2,580,640 bytes |
| Rust 1.98.1 | 836,068 | 0.67 ms | 505,512 bytes |

Rust decoded more than three times as fast and produced a smaller prototype. Go's prototype offered 27× the target burst rate and uses its standard library for the networking, storage and runtime orchestration. That headroom and the simpler build made Go the initial implementation choice. See [comparison commands](../benchmarks/ingestion/README.md) and [end-to-end measurements](../benchmarks/README.md) for actual intake and renderer costs. The isolated spike is independent of the distributed executable's size.

## Extending Glassbox

A collector normalizes source records into the [versioned event protocol](PROTOCOL.md), submits bounded batches and emits capture events for known gaps or changes in sampling. Adapters in `internal/runtime` own source lifetime and may call the store directly. Application and host adapters can use the loopback HTTP interface without importing Go code.

A host adapter opens or embeds the companion URL and forwards run, event, timestamp and zoom. The VS Code adapter also bridges workspace file links. It validates the origin and opens paths inside the current workspace. Host adapters do not interpret event data or hold runtime access.

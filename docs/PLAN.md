# Glassbox phased implementation plan

The product is a local inspector for work in progress. One recorder serves a standalone graphical companion, an editor sidebar and a native terminal. Each client uses the same run and event IDs. A fixed isometric camera, stable positions and directional motion tell the live story. Evidence preserves what its reporting source can establish.

## Phase 1 · Prove the live slice
- Use the same JSONL stream to compare a small Go and Rust ingestion path before settling the collector. Prefer a single executable and simple deployment when the available headroom supports it.
- Define version 1 of the metadata protocol. Build bounded per-run retention and a daemon that serves run-scoped cursors on localhost. Persist sanitized records in a capped store.
- Discover and attach to Docker using its selected client context. Start with lifecycle and exec events, mounts and sampled process identity or metrics where available.
- Exercise a real container, API and CLI evidence, export and replay, and viewer disconnect independence.

## Phase 2 · Make the story explorable
- Build a TypeScript/Three.js viewer with an on-demand 2D fallback. Implement four detail levels, stable placement, idle redraw suppression, a filterable history and overlapping lanes.
- Implement a shared deep link and a pinned event cursor, plus step, scrub, replay, live and keyboard actions. Add a native terminal view driven by the same run and event IDs.
- Exercise accessibility, a narrow viewport and replay determinism on recorded evidence.

## Phase 3 · Extend source coverage
- Accept opt-in structured application events and ingest documented agent hook metadata. Use explicit start/finish relationships and a source-reported policy decision.
- Add a bounded Linux process trace using strace when permitted. Record its start, stop and unavailability. Track source visibility, retention gaps, received time and out-of-order records.
- Run the instrumented developer-agent and thumbnail-worker scenarios in Docker. Verify denied and allowed request paths, generated output, and privacy.

## Phase 4 · Integrate and package
- Build a shared companion web bundle, VSIX, and Codex and Claude Code plugin archives. Verify editor install surfaces in isolated profiles where available. Supply companion links for hosts without verified embedding.
- Add Kubernetes namespace, pod and container selection via kubectl, using pod UID and the full runtime container ID across restarts. Track unavailable live environments.
- Build a local installable CLI with the viewer embedded, and test reconnect from a prior cursor.

## Phase 5 · Measure, verify and document
- Run repeated file-heavy workload baselines and headless, sidebar and deep capture modes. Include a parallel-actor burst of 10,000 events/s for ten seconds. Record what was actually measured.
- Document benchmarks, architecture tradeoffs, source semantics, platform coverage, installation and both acceptance runs. Record gaps separately from completed checks.

# Glassbox event protocol v1

The local JSON API accepts one event or up to 4,096 events per request. Send `Content-Type: application/json` to `POST /api/events`. Keep ingestion asynchronous and bounded in the source when the observed workload is latency-sensitive.

```json
{
  "version": 1,
  "id": "worker-write-42",
  "runId": "thumbnail-run",
  "sandboxId": "docker:resolved-container-id",
  "actor": { "id": "thumbnail-worker", "name": "Thumbnail worker", "kind": "worker", "pid": 21 },
  "ts": "2026-12-04T19:30:10.000Z",
  "kind": "file",
  "operation": "write",
  "phase": "finish",
  "target": { "kind": "file", "name": "thumbnail.png", "path": "/work/thumbnail.png" },
  "outcome": "ok",
  "source": "application",
  "correlationId": "thumbnail-42"
}
```

- Required fields are `version`, `id`, `runId`, `sandboxId`, `actor.id`, `ts`, `kind`, `operation`, `phase` and `source`. IDs should be stable and safe metadata. Generate process IDs using a source generation or process start time together with the PID.
- Kinds are `lifecycle`, `process`, `file`, `network`, `tool`, `policy`, `mount`, `metric` and `capture`. A phase is `start`, `finish` or `instant`. Paired events share an explicit `correlationId`. `parentId` can point to a parent event or its correlation ID. `actor.parentId` points to the responsible actor. Evidence from guessed relationships should set `inferred: true`.
- The recorder assigns `seq` and `receivedAt`. A run belongs to one sandbox. Duplicate IDs inside a run's retention window are idempotent. The timeline sorts by observation time with an event-ID tie break. Retention gaps and late arrival can change which records are present without changing the ID and timestamp of a pinned event.
- Report a denial from the deciding component as `kind: "policy"`, `outcome: "denied"` and `evidence.decision: "deny"`. A failure such as a timeout has its own outcome. Include byte counts only when measured. Zero bytes sent is retained only for direct policy evidence. A socket connect can supply an address and port. Report an HTTP path only from a source that knows it. Set `target.line` when a source provides a file location.
- `capture` events can report `evidence.sourceStatus`, `evidence.sampling` and a short `evidence.detail`. The coverage display shows classes observed so far. A source's available classes can be broader than any one observed run. Missing sources imply missing visibility.

| API | Returns |
| --- | --- |
| `GET /api/runs` | Current run snapshots with source information and retention counts |
| `GET /api/events?run=RUN&after=SEQ&limit=1000` | `events`, `next`, `oldest`, `dropped` and `generation`. Pass `after=next` and the previous `generation` on resume. A different generation produces a `reset` page from the first retained sequence. |
| `GET /api/event?run=RUN&id=EVENT` | One retained evidence record |
| `GET /api/record?run=RUN` | Bounded JSONL snapshot with retention headers |
| `POST /api/replay` | Import recording events with local control authorization. The CLI creates a reproducible replay run ID using the archive hash and carries the original event IDs and timestamps. |

No event can establish activity beyond the measurement supplied by its source. Missing volume, exit status, payload, path and policy fields stay absent when the source has no corresponding evidence.

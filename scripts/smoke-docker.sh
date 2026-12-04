#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"
cli="${GLASSBOX:-$root/bin/glassbox}"
scratch="$(mktemp -d)"
recorder=""
container=""
cleanup() {
  if [[ -n "$recorder" ]]; then kill "$recorder" 2>/dev/null || true; wait "$recorder" 2>/dev/null || true; fi
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null 2>&1 || true; fi
  rm -rf "$scratch"
}
trap cleanup EXIT

start_recorder() {
  local listen="$1"
  "$cli" serve --listen "$listen" --state "$scratch/state" >"$scratch/recorder.log" 2>&1 &
  recorder=$!
  for ((i=0; i<100; i++)); do
    if ! kill -0 "$recorder" 2>/dev/null; then cat "$scratch/recorder.log" >&2; return 1; fi
    GLASSBOX_URL="$(awk '/Glassbox recorder listening on/{print $NF}' "$scratch/recorder.log")"
    if [[ -n "$GLASSBOX_URL" ]] && curl -fsS "$GLASSBOX_URL/api/health" >/dev/null 2>&1; then
      export GLASSBOX_URL
      return
    fi
    sleep .05
  done
  cat "$scratch/recorder.log" >&2
  return 1
}
start_recorder 127.0.0.1:0

container="$(docker run --detach --rm "${GLASSBOX_SMOKE_IMAGE:-alpine:latest}" sleep 120)"
run="$("$cli" attach "$container" --process-interval 1s)"
docker exec "$container" true
event_id() {
  curl -fsS "$GLASSBOX_URL/api/events?run=$run&after=${1:-0}" |
    python3 -c 'import json,sys; print(next((e["id"] for e in json.load(sys.stdin)["events"] if e["operation"]=="exec_die"),""))'
}
event=""
for ((i=0; i<80; i++)); do
  event="$(event_id)"
  if [[ -n "$event" ]]; then break; fi
  sleep .05
done
[[ -n "$event" ]]
"$cli" event "$run" "$event" >"$scratch/event.json"
"$cli" record "$run" "$scratch/events.jsonl"

link="$("$cli" open "$run" "$event" --print)"
node scripts/smoke-viewer.mjs "$link" "$event"
python3 -B scripts/smoke-terminal.py "$cli" "$run" "$event"

# With both viewers closed, Docker exec stays observable through the recorder.
[[ "$(docker inspect --format '{{.State.Running}}' "$container")" == 'true' ]]
boundary="$(curl -fsS "$GLASSBOX_URL/api/events?run=$run" | python3 -c 'import json,sys; print(json.load(sys.stdin)["next"])')"
docker exec "$container" true
later=""
for ((i=0; i<80; i++)); do
  later="$(event_id "$boundary")"
  if [[ -n "$later" ]]; then break; fi
  sleep .05
done
[[ -n "$later" && "$later" != "$event" ]]
docker stop "$container" >/dev/null
container=""

first_address="${GLASSBOX_URL#http://}"
kill "$recorder"
wait "$recorder"
recorder=""
start_recorder "$first_address"
"$cli" event "$run" "$event" | cmp "$scratch/event.json" -
replay="$("$cli" replay "$scratch/events.jsonl")"
"$cli" event "$replay" "$event" |
  python3 -c 'import json,sys; a=json.load(open(sys.argv[1])); b=json.load(sys.stdin); assert all(a.get(k)==b.get(k) for k in ("id","ts","source","target","actor","outcome"))' "$scratch/event.json"
echo "Verified Docker capture, exact event in Chromium and native terminal, viewer disconnect, journal reopen and replay."

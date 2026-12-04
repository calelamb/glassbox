#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cli="${GLASSBOX:-$root/bin/glassbox}"
namespace="glassbox-smoke-$(date +%s)-$$"
scratch="$(mktemp -d)"
recorder=""
cleanup() {
  if [[ -n "$recorder" ]]; then kill "$recorder" 2>/dev/null || true; wait "$recorder" 2>/dev/null || true; fi
  kubectl delete namespace "$namespace" --ignore-not-found --wait=false >/dev/null 2>&1 || true
  python3 -c 'import shutil,sys; shutil.rmtree(sys.argv[1])' "$scratch"
}
trap cleanup EXIT

kubectl create namespace "$namespace" >/dev/null
kubectl create serviceaccount glassbox-test -n "$namespace" >/dev/null
kubectl run glassbox-test --namespace "$namespace" --image="${GLASSBOX_SMOKE_IMAGE:-alpine:latest}" \
  --image-pull-policy=IfNotPresent --overrides='{"spec":{"serviceAccountName":"glassbox-test","automountServiceAccountToken":false}}' --restart=Always --command -- sh -c 'sleep 30; exit 9' >/dev/null
kubectl wait --namespace "$namespace" --for=condition=Ready pod/glassbox-test --timeout=90s
"$cli" serve --listen 127.0.0.1:0 --state "$scratch/state" >"$scratch/recorder.log" 2>&1 &
recorder=$!
for ((i=0; i<100; i++)); do
  GLASSBOX_URL="$(awk '/Glassbox recorder listening on/{print $NF}' "$scratch/recorder.log")"
  if [[ -n "$GLASSBOX_URL" ]] && curl -fsS "$GLASSBOX_URL/api/health" >/dev/null 2>&1; then break; fi
  sleep .05
done
export GLASSBOX_URL
"$cli" kube containers -n "$namespace" --json |
  python3 -c 'import json,sys; rows=json.load(sys.stdin); assert len(rows)==1 and rows[0]["namespace"]==sys.argv[1] and rows[0]["pod"]=="glassbox-test"' "$namespace"
run="$("$cli" kube attach glassbox-test -n "$namespace" -c glassbox-test)"
for ((i=0; i<100; i++)); do
  curl -fsS "$GLASSBOX_URL/api/events?run=$run" > "$scratch/page.json"
  if python3 - "$scratch/page.json" <<'PY'
import json
import sys

events = json.load(open(sys.argv[1]))["events"]
running = [e for e in events if e["operation"] == "running"]
if len(running) < 2:
    sys.exit(1)
first, last = running[0], running[-1]
assert first["sandboxId"] == last["sandboxId"]
assert first["actor"]["id"] != last["actor"]["id"]
assert first["evidence"]["containerId"] != last["evidence"]["containerId"]
assert int(first["evidence"]["restartCount"]) < int(last["evidence"]["restartCount"])
PY
  then
    echo "Verified Kubernetes namespace selection and stable sandbox identity across a real container restart."
    exit 0
  fi
  sleep .5
done
cat "$scratch/page.json"
exit 1

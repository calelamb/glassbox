#!/usr/bin/env bash
set -euo pipefail

version=${1:?Usage: scripts/release.sh VERSION}
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][a-zA-Z0-9.-]+)?$ ]]; then
  echo 'Provide a semantic version' >&2
  exit 1
fi
platform="$(go env GOOS)-$(go env GOARCH)"
name="glassbox-${version}-${platform}"
destination="$(pwd)/dist"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$destination" "$stage/$name/licenses"
install -m 755 bin/glassbox "$stage/$name/glassbox"
install -m 644 LICENSE README.md "$stage/$name/"
mkdir -p "$stage/$name"/{docs,demos,benchmarks/ingestion,integrations}
install -m 644 docs/*.md "$stage/$name/docs/"
install -m 644 demos/README.md "$stage/$name/demos/"
install -m 644 benchmarks/{README.md,RESULTS.md,results.json} "$stage/$name/benchmarks/"
install -m 644 benchmarks/ingestion/README.md "$stage/$name/benchmarks/ingestion/"
install -m 644 integrations/README.md "$stage/$name/integrations/"
install -m 644 "$(go env GOROOT)/LICENSE" "$stage/$name/licenses/go.txt"
install -m 644 viewer/node_modules/three/LICENSE "$stage/$name/licenses/three.txt"
install -m 644 viewer/node_modules/@fontsource-variable/ibm-plex-sans/LICENSE "$stage/$name/licenses/ibm-plex-sans.txt"
install -m 644 viewer/node_modules/@fontsource/ibm-plex-mono/LICENSE "$stage/$name/licenses/ibm-plex-mono.txt"
while IFS='|' read -r module directory; do
  if [[ -z "$module" || "$module" == glassbox ]]; then
    continue
  fi
  label="${module//\//-}"
  shopt -s nullglob
  for license in "$directory"/LICENSE* "$directory"/NOTICE* "$directory"/COPYING* "$directory"/PATENTS*; do
    install -m 644 "$license" "$stage/$name/licenses/$label-${license##*/}.txt"
  done
done < <(go list -deps -f '{{with .Module}}{{.Path}}|{{.Dir}}{{end}}' ./cmd/glassbox | sort -u)
tar -C "$stage" -czf "$destination/$name.tar.gz" "$name"
integrations/package.sh "$destination"
(
  cd "$destination"
  sha256sum "$name.tar.gz" glassbox.vsix glassbox-codex.zip glassbox-claude.zip glassbox-antigravity.zip > SHA256SUMS
)

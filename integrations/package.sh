#!/usr/bin/env sh
set -eu

integrations=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
output=${1:-"$integrations/../dist"}
mkdir -p "$output"
output=$(CDPATH='' cd -- "$output" && pwd)
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT HUP INT TERM

cp -R "$integrations/vscode" "$stage/vscode"
if [ -f "$integrations/../LICENSE" ]; then
  cp "$integrations/../LICENSE" "$stage/vscode/LICENSE"
fi
(
  cd "$stage/vscode"
  npx --yes @vscode/vsce@4.1.1 package --no-dependencies --allow-missing-repository \
    --out "$output/glassbox.vsix"
)

for host in codex claude; do
  cp -R "$integrations/marketplaces/$host" "$stage/$host"
  mkdir -p "$stage/$host/plugins"
  cp -R "$integrations/plugins/$host" "$stage/$host/plugins/glassbox"
  cp "$integrations/shared/hook.py" "$stage/$host/plugins/glassbox/hooks/hook.py"
  cp "$integrations/../LICENSE" "$stage/$host/plugins/glassbox/LICENSE"
  (
    cd "$stage/$host"
    zip -q -r -FS "$output/glassbox-$host.zip" .
  )
done
mkdir -p "$stage/antigravity"
cp -R "$integrations/plugins/antigravity" "$stage/antigravity/glassbox"
mkdir -p "$stage/antigravity/glassbox/scripts"
cp "$integrations/shared/hook.py" "$stage/antigravity/glassbox/scripts/hook.py"
cp "$integrations/../LICENSE" "$stage/antigravity/glassbox/LICENSE"
(
  cd "$stage/antigravity"
  zip -q -r -FS "$output/glassbox-antigravity.zip" glassbox
)

#!/usr/bin/env sh
set -eu

tests=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
package=${1:-"$tests/../../dist/glassbox.vsix"}
editor=${GLASSBOX_VSCODE:-code}
profile=$(mktemp -d)
trap 'rm -rf -- "$profile"' EXIT HUP INT TERM

"$editor" --user-data-dir "$profile/data" --extensions-dir "$profile/extensions" \
  --install-extension "$package"
mkdir "$profile/workspace"
cp -R "$tests/editor" "$profile/editor"
"$editor" --user-data-dir "$profile/data" --extensions-dir "$profile/extensions" \
  --extensionDevelopmentPath="$profile/editor" --extensionTestsPath="$profile/editor/test.js" \
  --disable-workspace-trust --skip-welcome --new-window "$profile/workspace"
# Some Linux launchers detach and do not forward extension-host output.
elapsed=0
while [ "$elapsed" -lt 20 ]; do
  if rg --glob renderer.log 'GLASSBOX_EDITOR_SMOKE_OK' "$profile/data/logs" 2>/dev/null; then
    printf '%s\n' 'Verified the packaged Glassbox sidebar-to-inspector pin handoff.'
    exit 0
  fi
  sleep 1
  elapsed=$((elapsed + 1))
done
rg --glob renderer.log 'webview did not request|Extension tests failed|Failed to load' "$profile/data/logs" >&2 || true
exit 1

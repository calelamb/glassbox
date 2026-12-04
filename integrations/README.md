# Host integrations

Start the local recorder with `glassbox serve`. To open a specific run or pinned event from any editor terminal, run `glassbox open RUN [EVENT]`. The graphical companion uses the same run and event IDs as the terminal inspector.

| Host | View and open command | Host telemetry | What ran on Linux |
| --- | --- | --- | --- |
| VS Code | Activity Bar Glance, expanded editor tab, and **Glassbox: Open Companion** | The editor displays telemetry collected by the daemon | VSIX installed and activated in VS Code 1.148.0. Selected a recorded hook fixture event in the actual viewer and verified that the expanded webview opened its run, event and timestamp. |
| Codex | `$glassbox:open` and `glassbox open RUN [EVENT]` | Session and subagent lifecycle and tool start/finish for supported local tool paths | Codex CLI 0.166.0 installed the plugin. The app server listed one skill and all six hooks for review. Hook payloads exercised against a local receiver. Desktop installation and signed-in session dispatch remain untested. |
| Claude Code | `/glassbox:open RUN [EVENT]` and `glassbox open RUN [EVENT]` | Session and subagent lifecycle, tool start/success/failure, and explicit auto-mode denials | Claude Code 2.1.337 validated and installed the marketplace, and reported one skill and eight hooks. Hook payloads exercised against a local receiver. Signed-in session dispatch remains untested. |
| Cursor | The shared VSIX through **Extensions: Install from VSIX…** in supported Cursor IDE builds. Use `glassbox open RUN [EVENT]` from a terminal with Cursor Agent. | Collector feeds displayed through the shared VSIX or companion | Cursor Agent 2026.11.05-86047df reported its version. The `cursor` wrapper reported that the Cursor IDE was unavailable. Cursor IDE install and rendering remain untested. |
| Antigravity | Local plugin with `/glassbox-open` and `glassbox open RUN [EVENT]` | Conversation start and correlated tool start/finish | Antigravity CLI 1.5.9 validated, installed, and listed one skill and one hook group. Hook payloads exercised against a local receiver. Standalone UI and signed-in session dispatch remain untested. |

## VS Code and Cursor

Build the VSIX with `integrations/package.sh`, then run `code --install-extension dist/glassbox.vsix` in VS Code or use **Extensions: Install from VSIX…** in Cursor. Choose **Glassbox** in the Activity Bar. **Glassbox: Select Run or Event** accepts `RUN [EVENT]` or a companion URL. **Open Expanded Inspector** starts at Activity when Glance is selected. **Open Companion** carries the current pin to the browser. The extension keeps the last viewer selection in workspace state. Set `glassbox.port` in the application settings if the local daemon uses a different port. [VS Code webviews](https://code.visualstudio.com/api/extension-guides/webview), [VS Code packaging](https://code.visualstudio.com/api/working-with-extensions/publishing-extension), [Cursor VSIX support](https://forum.cursor.com/t/how-to-install-exact-extension-of-vs-code-in-cursor/144779).

Use `vscode://glassbox.inspector/open?run=RUN&event=EVENT` to open the expanded inspector from an external link. Add `at` and `zoom` when needed. Evidence links can open an existing file and line within the local workspace. VS Code for the Web, SSH remoting and Windows remain untested.

## Codex

Extract `dist/glassbox-codex.zip` to a persistent directory and install its local marketplace.

```sh
codex plugin marketplace add /absolute/path/to/extracted/codex
codex plugin add glassbox@glassbox-local
```

Open a new session. Review and trust the Glassbox definitions under `/hooks` in Codex CLI or **Settings > Hooks** in the desktop app. In the desktop app, a local marketplace can also be selected in the Plugins Directory. Use `$glassbox:open` with the run and optional event ID, or use the terminal command directly. The package uses Codex’s compatibility manifest because the 0.166.0 app server skipped hooks declared in a portable root manifest. [OpenAI plugin packaging](https://developers.openai.com/plugins/build/plugins), [Codex hook events and trust](https://learn.chatgpt.com/docs/hooks), [Codex portable hook issue](https://github.com/openai/codex/issues/47925).

## Claude Code

Extract `dist/glassbox-claude.zip` to a persistent directory and install the marketplace.

```sh
claude plugin marketplace add /absolute/path/to/extracted/claude
claude plugin install glassbox@glassbox-local
```

For a one-session install, use `claude --plugin-dir /absolute/path/to/extracted/claude/plugins/glassbox`. Open a new session and use `/glassbox:open RUN [EVENT]` or the terminal command. [Claude Code plugin installation](https://code.claude.com/docs/en/plugins/install), [Claude Code hook reference](https://code.claude.com/docs/en/hooks).

## Antigravity

Extract `dist/glassbox-antigravity.zip` and run `agy plugin install /absolute/path/to/extracted/antigravity/glassbox`. Use `/glassbox-open` with the run and optional event ID, or run the terminal command. The standalone IDE can discover a plugin directory in the project’s `.agents/plugins/`; the local CLI install was verified. [Antigravity plugin management](https://antigravity.google/docs/plugins?tab=cli), [Antigravity hook reference](https://antigravity.google/docs/hooks/).

## Hook capture

The bundled adapters require Python 3.9 or later. Set environment variables before launching the agent host.

- `GLASSBOX_RUN` sets a common run ID when attaching other sources. The default is the host's session or conversation ID.
- `GLASSBOX_SANDBOX` sets the sandbox ID for the run. The default is `local`. When combining hooks with Docker, use the same `GLASSBOX_RUN` as `glassbox attach --run` and set `GLASSBOX_SANDBOX=docker:<full-container-id>`.
- `GLASSBOX_URL` sets a loopback HTTP origin for the hook sender. The default is `http://127.0.0.1:7337`. The editor uses its own `glassbox.port` setting.

Hooks forward event type, actor identity, tool name and correlation metadata. Prompts, command and tool arguments, tool responses, model output, transcript paths, workspace paths and error text stay out of the event. Codex’s post-tool hook can fire after a nonzero command exit, so its tool outcome is `unknown`. Claude Code reports `denied` only for its explicit `PermissionDenied` event, which covers its auto-mode classifier. Antigravity reports tool failure from the presence of its documented runtime error field.

The hook process passes the small event to a detached sender with a 200 ms socket timeout. Sends are best effort and unqueued. A disconnected daemon or a payload above 4 MiB can leave gaps. The recorded timestamp is when the hook received the event.

Each adapter was also exercised against Glassbox’s HTTP ingest and event store with a synthetic hook payload. The stored start and finish records shared a correlation ID, and the fixture’s secret marker was absent from the records. The built CLI generated an evidence-level companion URL for the same run and event.

## Build and test

```sh
integrations/package.sh dist
python3 -B -m unittest discover -s integrations/tests -p 'test_*.py'
node --test integrations/tests/selection.test.js
integrations/tests/editor-smoke.sh dist/glassbox.vsix
```

Packaging uses Node.js, npm and ZIP. The editor smoke test needs the desktop VS Code launcher and a graphical session. It creates a temporary editor profile and a fixture server, then checks that the expanded inspector receives the selected run, event and timestamp from the ambient view. The hook tests exercise the command entry points without launching a model session.

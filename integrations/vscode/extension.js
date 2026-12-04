const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');
const {readSelection, parseSelection, viewerUrl} = require('./selection');

const selectionKey = 'viewerSelection';

function daemonOrigin() {
  const port = vscode.workspace.getConfiguration('glassbox').get('port', 7337);
  return `http://127.0.0.1:${port}`;
}

function escapeAttribute(value) {
  return value.replace(/[&"<>]/g, character => ({
    '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;'
  })[character]);
}

function setFrame(webview, media, origin, selection) {
  const nonce = crypto.randomBytes(16).toString('base64');
  const script = webview.asWebviewUri(vscode.Uri.joinPath(media, 'bridge.js'));
  const style = webview.asWebviewUri(vscode.Uri.joinPath(media, 'view.css'));
  const url = viewerUrl(origin, selection, true);

  webview.html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${origin}; script-src 'nonce-${nonce}'; style-src ${webview.cspSource}">
<link rel="stylesheet" href="${style}">
<title>Glassbox</title>
</head>
<body>
<iframe title="Glassbox inspector" data-url="${escapeAttribute(url)}" sandbox="allow-same-origin allow-scripts allow-downloads"></iframe>
<div id="offline" hidden>
  <p>Glassbox could not connect on port ${new URL(origin).port || '80'}.</p>
  <p>Start the daemon with <code>glassbox serve</code>.</p>
  <button id="retry" type="button">Retry</button>
  <button id="companion" type="button">Open Companion</button>
</div>
<script src="${script}" nonce="${nonce}"></script>
</body>
</html>`;
}

function activate(context) {
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  const options = {enableScripts: true, localResourceRoots: [media]};
  let selection = context.workspaceState.get(selectionKey, {});
  let glance;
  let inspector;

  function remember(next) {
    if (JSON.stringify(next) === JSON.stringify(selection)) return;
    selection = next;
    void context.workspaceState.update(selectionKey, selection);
  }

  function connect(webview, disposables) {
    disposables.push(webview.onDidReceiveMessage(message => {
      if (message?.type === 'glassbox:selection' && typeof message.url === 'string') {
        try {
          remember(parseSelection(message.url, daemonOrigin()));
        } catch {
          // A malformed selection cannot replace the current one.
        }
      }
      if (message?.type === 'glassbox:companion') void showCompanion();
      if (message?.type === 'glassbox:open-file') void openWorkspaceFile(message.path, message.line);
    }));
  }

  async function openWorkspaceFile(file, line) {
    if (typeof file !== 'string' || !file || file.length > 4096) return;
    const choices = [];
    for (const folder of vscode.workspace.workspaceFolders || []) {
      if (folder.uri.scheme !== 'file') continue;
      try {
        const root = await fs.realpath(folder.uri.fsPath);
        const candidate = await fs.realpath(path.resolve(root, file));
        const relative = path.relative(root, candidate);
        if (!relative || relative === '..' || relative.startsWith('..' + path.sep) ||
            path.isAbsolute(relative) || !(await fs.stat(candidate)).isFile()) continue;
        if (!choices.some(choice => choice.file === candidate)) {
          choices.push({label: relative, description: folder.name, file: candidate});
        }
      } catch {
        // The recorder can refer to a file outside this workspace or deleted since capture.
      }
    }
    if (!choices.length) {
      void vscode.window.showInformationMessage('The recorded file is unavailable in this local workspace.');
      return;
    }
    const selected = choices.length === 1 ? choices[0] : await vscode.window.showQuickPick(choices, {
      placeHolder: 'Select the workspace file for this event'
    });
    if (!selected) return;
    try {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(selected.file));
      const position = new vscode.Position(
        Number.isSafeInteger(line) && line > 0 ? Math.min(line, document.lineCount) - 1 : 0, 0);
      await vscode.window.showTextDocument(document, {selection: new vscode.Range(position, position)});
    } catch {
      void vscode.window.showInformationMessage('The recorded file could not be opened.');
    }
  }

  function render(webview, expanded) {
    const zoom = selection.zoom || (expanded ? '2' : '1');
    const displayZoom = expanded && zoom === '1' ? '2' : zoom;
    setFrame(webview, media, daemonOrigin(), {...selection, zoom: displayZoom});
  }

  async function showCompanion() {
    const url = viewerUrl(daemonOrigin(), selection, false);
    await vscode.env.openExternal(vscode.Uri.parse(url));
  }

  function showInspector() {
    if (!inspector) {
      inspector = vscode.window.createWebviewPanel(
        'glassbox.inspector', 'Glassbox Inspector', vscode.ViewColumn.Active, options);
      const subscriptions = [];
      connect(inspector.webview, subscriptions);
      inspector.onDidDispose(() => {
        inspector = undefined;
        for (const subscription of subscriptions) subscription.dispose();
      });
    } else {
      inspector.reveal();
    }
    render(inspector.webview, true);
  }

  async function showSidebar(query) {
    const next = typeof query === 'string' ? readSelection(query) : undefined;
    await vscode.commands.executeCommand('glassbox.glance.focus');
    if (next) {
      remember(next);
      if (glance) render(glance.webview, false);
    }
  }

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('glassbox.glance', {
      resolveWebviewView(view) {
        glance = view;
        view.webview.options = options;
        const subscriptions = [];
        connect(view.webview, subscriptions);
        render(view.webview, false);
        subscriptions.push(view.onDidChangeVisibility(() => {
          if (view.visible) render(view.webview, false);
        }));
        view.onDidDispose(() => {
          glance = undefined;
          for (const subscription of subscriptions) subscription.dispose();
        });
      }
    }),
    vscode.commands.registerCommand('glassbox.select', async () => {
      const input = await vscode.window.showInputBox({
        prompt: 'Enter a run ID and optional event ID, or paste a Glassbox link.',
        placeHolder: 'RUN [EVENT]',
        value: selection.run ? viewerUrl(daemonOrigin(), selection, false) : ''
      });
      if (!input?.trim()) return;
      try {
        remember(parseSelection(input, daemonOrigin()));
        if (glance?.visible) render(glance.webview, false);
        if (inspector?.visible) render(inspector.webview, true);
        if (!glance?.visible && !inspector?.visible) showInspector();
      } catch (error) {
        void vscode.window.showErrorMessage(error.message);
      }
    }),
    vscode.commands.registerCommand('glassbox.showSidebar', showSidebar),
    vscode.commands.registerCommand('glassbox.inspect', showInspector),
    vscode.commands.registerCommand('glassbox.companion', showCompanion),
    vscode.window.registerUriHandler({
      async handleUri(uri) {
        try {
          if (uri.path === '/sidebar') {
            await showSidebar(uri.query);
          } else if (uri.path === '/open') {
            remember(readSelection(uri.query));
            showInspector();
          }
        } catch (error) {
          void vscode.window.showErrorMessage(error.message);
        }
      }
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration('glassbox.port')) return;
      if (glance?.visible) render(glance.webview, false);
      if (inspector?.visible) render(inspector.webview, true);
    })
  );
}

module.exports = {activate};

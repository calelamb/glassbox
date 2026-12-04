const assert = require('node:assert/strict');
const http = require('node:http');
const vscode = require('vscode');

exports.run = async () => {
  const requests = [];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname !== '/') {
      response.writeHead(404).end();
      return;
    }
    requests.push(url);
    response.setHeader('Content-Type', 'text/html');
    response.setHeader('Content-Security-Policy',
      "default-src 'self'; script-src 'nonce-glassbox-smoke'; frame-ancestors 'self' vscode-webview: vscode-file://vscode-app https://*.vscode-cdn.net");
    response.end(`<!doctype html><title>Glassbox smoke fixture</title><script nonce="glassbox-smoke">
      const destination = new URL(location.href);
      destination.searchParams.set('run', 'extension-smoke');
      destination.searchParams.set('event', 'event-21');
      destination.searchParams.set('at', '2026-12-04T12:00:00Z');
      parent.postMessage({type:'glassbox:selection',url:destination.href}, '*');
    </script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await vscode.workspace.getConfiguration('glassbox').update(
      'port', server.address().port, vscode.ConfigurationTarget.Global);
    const extension = vscode.extensions.getExtension('glassbox.inspector');
    assert.ok(extension, 'packaged Glassbox is installed');
    await extension.activate();
    const waitFor = async predicate => {
      const stop = Date.now() + 10000;
      while (Date.now() < stop) {
        if (predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      assert.fail('webview did not request the expected URL: ' + requests.map(url => url.href));
    };
    await vscode.commands.executeCommand('glassbox.showSidebar', 'run=launcher-smoke&zoom=1');
    await waitFor(() => requests.some(url =>
      url.searchParams.get('run') === 'launcher-smoke' &&
      url.searchParams.get('embedded') === '1' && url.searchParams.get('zoom') === '1'));
    await new Promise(resolve => setTimeout(resolve, 500));
    await vscode.commands.executeCommand('glassbox.inspect');
    await waitFor(() => requests.some(url =>
      url.searchParams.get('zoom') === '2' &&
      url.searchParams.get('embedded') === '1' &&
      url.searchParams.get('run') === 'extension-smoke' &&
      url.searchParams.get('event') === 'event-21' &&
      url.searchParams.get('at') === '2026-12-04T12:00:00Z'));
    console.log('GLASSBOX_EDITOR_SMOKE_OK', ...requests.map(url => url.search));
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
};

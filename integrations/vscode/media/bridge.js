const vscode = acquireVsCodeApi();
const frame = document.querySelector('iframe');
const offline = document.getElementById('offline');
const url = new URL(frame.dataset.url);
let deadline;

function load() {
  offline.hidden = true;
  clearTimeout(deadline);
  frame.src = url.href;
  deadline = setTimeout(() => { offline.hidden = false; }, 4000);
}

window.addEventListener('message', event => {
  if (event.source !== frame.contentWindow || event.origin !== url.origin) return;
  const message = event.data;
  if (message?.type === 'glassbox:ready') {
    clearTimeout(deadline);
    offline.hidden = true;
    return;
  }
  if (message?.type === 'glassbox:open-file' && typeof message.path === 'string') {
    vscode.postMessage({type: 'glassbox:open-file', path: message.path, line: message.line});
    return;
  }
  if (message?.type !== 'glassbox:selection' || typeof message.url !== 'string') return;
  clearTimeout(deadline);
  offline.hidden = true;
  vscode.postMessage({type: 'glassbox:selection', url: message.url});
});

document.getElementById('retry').addEventListener('click', load);
document.getElementById('companion').addEventListener('click', () => {
  vscode.postMessage({type: 'glassbox:companion'});
});
load();

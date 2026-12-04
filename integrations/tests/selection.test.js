const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readSelection, parseSelection, viewerUrl } = require('../vscode/selection');

const origin = 'http://127.0.0.1:7337';
const pin = {run: 'build / 1', event: 'e=1', at: '2026-12-04T12:00:00Z', zoom: '4'};

test('round-trips pins through embedded and companion URLs', () => {
  const embedded = viewerUrl(origin, pin, true);
  assert.equal(new URL(embedded).searchParams.get('embedded'), '1');
  assert.deepEqual(parseSelection(embedded, origin), pin);
  const expanded = viewerUrl(origin, parseSelection(embedded, origin), false);
  assert.equal(new URL(expanded).searchParams.get('embedded'), null);
  assert.deepEqual(parseSelection(expanded, origin), pin);
});

test('limits URL sources and supported selection parameters', () => {
  assert.throws(() => parseSelection('https://example.com/?run=x', origin));
  assert.throws(() => parseSelection(origin + '/api/events?run=x', origin));
  assert.throws(() => parseSelection(origin + '/?event=x', origin));
  assert.deepEqual(readSelection('?run=x&zoom=5&ignored=other'), {run: 'x'});
  assert.deepEqual(parseSelection('run-3 e-72', origin), {run: 'run-3', event: 'e-72'});
  assert.throws(() => parseSelection('run-3 e-72 discarded', origin));
});

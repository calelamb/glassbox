import assert from 'node:assert/strict';
import test from 'node:test';
import { History, PendingRequests, ActorPositions, buildSpans, visualMotion, stablePosition } from '../src/model.ts';

const at = (seq, properties = {}) => ({
  id: `e${seq}`, seq, ts: new Date(seq * 1000).toISOString(),
  actor: { id: 'a', name: 'worker', kind: 'process' }, operation: 'connect',
  target: { kind: 'endpoint', name: 'example.invalid' }, kind: 'network', phase: 'instant', ...properties,
});

test('history bounds retention, preserves the server cursor, and orders late records by source time', () => {
  const history = new History(3);
  history.ingest({ events: [at(1), at(2), at(2), at(3), at(4, { ts: at(1).ts })], next: 4, oldest: 1, dropped: 0 });
  assert.equal(history.cursor, 4);
  assert.equal(history.get('e1'), undefined);
  assert.deepEqual(history.ordered().map(({ id }) => id), ['e4', 'e2', 'e3']);
  history.ingest({ events: [], next: 8, oldest: 5, dropped: 4 });
  assert.equal(history.cursor, 8);
  assert.equal(history.dropped, 4);
});

test('correlated spans preserve overlap and distinguish outstanding work from a finished response', () => {
  const records = [at(1, { phase: 'start', correlationId: 'request1' }), at(2, { phase: 'start', correlationId: 'request2' }), at(3, { phase: 'finish', correlationId: 'request1', outcome: 'ok' })];
  const spans = buildSpans(records);
  assert.deepEqual(spans.map((span) => [span.start.id, span.end?.id, span.lane]), [['e1', 'e3', 0], ['e2', undefined, 1]]);
});

test('network directions and policy stop cues require the recorded event evidence', () => {
  assert.equal(visualMotion(at(1, { phase: 'start' })), 'request');
  assert.equal(visualMotion(at(1, { phase: 'finish', outcome: 'ok' })), 'response');
  assert.equal(visualMotion(at(1, { phase: 'finish', outcome: 'error' })), 'failure');
  assert.equal(visualMotion(at(1, { kind: 'policy', outcome: 'denied' })), 'denial');
  assert.equal(visualMotion(at(1, { kind: 'file', operation: 'read' })), 'read');
  assert.equal(visualMotion(at(1, { kind: 'file', operation: 'write' })), 'write');
});

test('stable positions depend on identity and mount locations lie on the enclosure boundary', () => {
  assert.deepEqual(stablePosition('actor', 'a'), stablePosition('actor', 'a'));
  assert.notDeepEqual(stablePosition('actor', 'a'), stablePosition('actor', 'b'));
  assert.equal(stablePosition('mount', '/work')[0], 3.8);
});

test('a response closes its request despite a different operation name and late arrival', () => {
  const response = at(2, { operation: 'response', correlationId: 'req', phase: 'finish', parentId: 'e1', outcome: 'ok' });
  const start = at(1, { operation: 'request', correlationId: 'req', phase: 'start', ts: at(3).ts });
  const spans = buildSpans([response, start]);
  assert.deepEqual(spans.map((span) => [span.start.id, span.end?.id]), [['e1', 'e2']]);
});

test('live waiting is cleared by an explicitly linked finish with no correlation field', () => {
  const requests = new PendingRequests();
  requests.ingest(at(1, { phase: 'start', correlationId: 'req' }));
  assert.deepEqual([...requests.values()].map(({ id }) => id), ['e1']);
  requests.ingest(at(2, { phase: 'finish', operation: 'response', parentId: 'e1' }));
  assert.equal([...requests.values()].length, 0);
});

test('late actors get free stable slots without displacing visible actors', () => {
  const positions = new ActorPositions();
  const agent = positions.reserve('scripted-developer-agent');
  const child = positions.reserve('test-runner-29');
  assert.ok(Math.hypot(agent[0] - child[0], agent[2] - child[2]) >= 0.72);
  assert.deepEqual(positions.reserve('scripted-developer-agent'), agent);
});

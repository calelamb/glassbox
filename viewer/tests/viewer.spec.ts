import { expect, test, type Page } from '@playwright/test';

const run = {
  id: 'run_fixture', sandboxId: 'sandbox', name: 'Receipt worker', startedAt: '2026-12-04T19:01:00Z', mode: 'fixture',
  retained: 4, dropped: 0, sources: [
    { name: 'application', classes: ['file', 'network', 'policy'], startedAt: '2026-12-04T19:01:00Z', sampling: 'all', dropped: 0 },
  ],
};
const event = (seq: number, fields: object = {}) => ({
  id: `event_${seq}`, seq, version: 1, runId: run.id, sandboxId: run.sandboxId,
  ts: `2026-12-04T19:01:0${seq}Z`, receivedAt: `2026-12-04T19:01:0${seq}Z`,
  actor: { id: 'worker-1', name: 'Receipt worker', kind: 'agent', pid: 19 }, kind: 'network',
  operation: 'request', phase: 'instant', source: 'application', ...fields,
});
const fixture = [
  event(1, { kind: 'file', operation: 'read', target: { kind: 'file', name: 'task.md', path: '/work/task.md', line: 3 } }),
  event(2, { kind: 'policy', operation: 'request', outcome: 'denied', target: { kind: 'endpoint', host: 'blocked.test', name: 'blocked.test' } }),
  event(3, { phase: 'start', correlationId: 'local', target: { kind: 'endpoint', name: 'receipt.test' } }),
  event(4, { operation: 'response', parentId: 'event_3', phase: 'finish', correlationId: 'local', outcome: 'ok', target: { kind: 'endpoint', name: 'receipt.test' } }),
];

async function api(page: Page, records = fixture) {
  await page.route('**/api/runs', (route) => route.fulfill({ json: [run] }));
  await page.route('**/api/events?*', (route) => {
    const after = Number(new URL(route.request().url()).searchParams.get('after'));
    return route.fulfill({ json: { events: records.filter(({ seq }) => seq > after), next: records.length, oldest: 1, dropped: 0 } });
  });
}

test('an evidence link restores the event and inspection survives a later poll', async ({ page }) => {
  const records = [...fixture];
  await api(page, records);
  await page.goto('/?renderer=canvas&run=run_fixture&event=event_2&zoom=4');
  await expect(page.getByRole('heading', { name: 'Evidence' })).toBeVisible();
  await expect(page.getByText('blocked.test', { exact: true }).last()).toBeVisible();
  records.push(event(5, { kind: 'file', operation: 'write', target: { kind: 'file', name: 'receipt.json' } }));
  await expect(page.getByText('5 events')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Unpin selected event' })).toBeVisible();
  await expect(page).toHaveURL(/event=event_2/);
  await page.getByRole('button', { name: 'Coverage' }).click();
  await expect(page.getByText('application', { exact: true }).last()).toBeVisible();
});

test('replaying a fixture includes a wall denial and can be stepped at a 300px width', async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 900 });
  await api(page);
  await page.goto('/?renderer=canvas');
  await expect(page.getByText('4 events')).toBeVisible();
  await expect(page.getByText('Fixture', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Restart replay' }).click();
  await page.getByRole('button', { name: 'Next event' }).click();
  await page.getByRole('button', { name: 'Next event' }).click();
  await expect(page.getByText('Stopped at the wall')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(300);
  await page.getByRole('button', { name: 'Return to live' }).click();
  await expect(page.getByText('Response received')).toBeVisible();
});

test('idle visualization stops rendering and zooming invalidates the frame', async ({ page }) => {
  await api(page);
  await page.goto('/');
  await expect(page.locator('[data-renderer]')).toBeVisible();
  await expect(page.getByText('4 events')).toBeVisible();
  await page.waitForTimeout(850);
  const scene = page.locator('[data-renderer]');
  const first = Number(await scene.getAttribute('data-frames'));
  await page.waitForTimeout(400);
  expect(Number(await scene.getAttribute('data-frames'))).toBe(first);
  await page.getByRole('button', { name: 'Activity', exact: true }).click();
  await expect.poll(async () => Number(await scene.getAttribute('data-frames'))).toBeGreaterThan(first);
});

test('an embedded viewer announces readiness and restores a shareable event selection', async ({ page }) => {
  await api(page);
  await page.route('**/frame-test', (route) => route.fulfill({ contentType: 'text/html', body: `
    <script>
    window.addEventListener('message', ({ data, origin }) => {
      if (origin !== location.origin) return;
      if (data.type === 'glassbox:ready') document.body.dataset.ready = 'yes';
      if (data.type === 'glassbox:selection') document.body.dataset.selection = data.url;
    });
    </script>
    <body><iframe src="/?embedded=1&renderer=canvas&run=run_fixture&event=event_2&zoom=2"></iframe></body>
  ` }));
  await page.goto('/frame-test');
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'yes');
  await expect(page.locator('body')).toHaveAttribute('data-selection', /event=event_2.*zoom=2/);
  await page.frameLocator('iframe').getByRole('button', { name: 'Causality' }).click();
  await expect(page.locator('body')).toHaveAttribute('data-selection', /event=event_2.*zoom=3/);
});

test('reconnect discards prior-generation history and preserves a pinned record', async ({ page }) => {
  let generation = 'first';
  await page.route('**/api/runs', (route) => route.fulfill({ json: [run] }));
  await page.route('**/api/events?*', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const reset = !!params.get('generation') && params.get('generation') !== generation;
    const after = reset ? 0 : Number(params.get('after'));
    const records = generation === 'first' ? fixture : [event(1, { id: 'new_event', kind: 'file', operation: 'write', target: { kind: 'file', name: 'replacement.txt' } })];
    return route.fulfill({ json: { generation, reset, events: records.filter(({ seq }) => seq > after), next: records.length, oldest: 1, dropped: 0 } });
  });
  await page.goto('/?renderer=canvas&run=run_fixture&event=event_2&zoom=4');
  await expect(page.getByText('4 events')).toBeVisible();
  generation = 'second';
  await expect(page.getByText('1 event', { exact: true })).toBeVisible();
  await expect(page.locator('#stream')).toContainText('replacement.txt');
  await expect(page.locator('#detail')).toContainText('blocked.test');
  await expect(page).toHaveURL(/event=event_2/);
});

test('collapsed filters show the active count and keep the search results at sidebar width', async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 800 });
  await api(page);
  await page.goto('/?embedded=1&renderer=canvas');
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await page.getByRole('combobox', { name: 'Outcome', exact: true }).selectOption('denied');
  await page.getByRole('button', { name: 'Filters (1)', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Outcome', exact: true })).toBeHidden();
  await expect(page.locator('#stream .event-row')).toHaveCount(1);
  await expect(page.locator('#stream')).toContainText('Denied');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(300);
});

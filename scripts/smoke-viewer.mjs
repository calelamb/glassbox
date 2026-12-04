import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../viewer/package.json', import.meta.url));
const { chromium } = require('playwright');
const [url, eventID] = process.argv.slice(2);
const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: 360, height: 700 } });
  await page.goto(url);
  await page.getByRole('heading', { name: 'Evidence' }).waitFor();
  await page.getByText(eventID, { exact: true }).last().waitFor();
  assert.equal(new URL(page.url()).searchParams.get('event'), eventID);
  await page.getByRole('button', { name: 'Glance', exact: true }).click();
  await page.locator('[data-renderer="three"]').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('event'), eventID);
  await page.close();
} finally {
  await browser.close();
}

/**
 * The review site's mod pane cuts a release from its status row, as the mod does (#2252). Its "release due" button asks
 * Kevin to confirm with the mod's own question, then asks tf's loop to cut it and reads "releasing…" until the loop
 * answers. Before, the button drew but a click did nothing. The pane is the right column's `mod` tab, at `/mod/` (#2182). The status row sits in the page's top row (#2181).
 */
import { type Browser, chromium, type Page, type Route } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { freeReviewPort, serveReview } from '../../../review-server.ts';

const WAIT_MS = 15_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string) => serveReview(cwd);

const SHA = `abcdef1${'0'.repeat(33)}`;

// A snapshot as tf's loop answers /state with a release due, as state.ts offers it.
const SNAPSHOT = {
  builtAt: new Date().toISOString(),
  main: { state: 'STOP', label: 'passing', tone: 'green' },
  release: { due: true, sha: SHA, tag: 'v2026.12.09-abcdef1', since: '3 commits since v2026.12.01-1234567' },
  issues: [],
};

/**
 * Clicking "release due" asks the mod's question in a confirm dialog. On accept the page posts the offered sha to the
 * loop and the button reads "releasing…" while the loop works, as the mod's busy label does.
 */
test.skip('The review site cuts a release from the mod pane status row once confirmed', async () => {
  const cwd = gitRepo();
  freeReviewPort(cwd);
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: SNAPSHOT, settings: {}, agents: [] }) }),
  );
  const posts: { method: string; url: string }[] = [];
  const held: Route[] = [];
  await page.route('**/api/release*', route => {
    posts.push({ method: route.request().method(), url: route.request().url() });
    held.push(route);
  });
  onTestFinished(async () => {
    await Promise.all(held.map(route => route.abort().catch(() => undefined)));
  });
  const asked: string[] = [];
  page.on('dialog', dialog => {
    asked.push(dialog.message());
    void dialog.accept();
  });
  await page.goto(new URL('mod/', url).href);

  const status = page.locator('header.status-bar .status-row');
  const release = status.locator('button', { hasText: /^releas/ });
  await status.locator('button', { hasText: 'release due' }).waitFor({ timeout: WAIT_MS });
  await release.click();

  expect(asked).toEqual(['3 commits since v2026.12.01-1234567. Release abcdef1 as v2026.12.09-abcdef1?']);
  await expect.poll(() => posts.length, { timeout: WAIT_MS }).toBe(1);
  expect(posts[0]?.method).toBe('POST');
  expect(new URL(posts[0]?.url ?? '').searchParams.get('sha')).toBe(SHA);
  await expect.poll(() => release.textContent(), { timeout: WAIT_MS }).toBe('releasing…');
  expect(await release.locator('span').getAttribute('class')).toContain('tone-warning');
}, 60_000);

/**
 * The review site's copy of the mod pane draws every text style the shared pane look names, bold included, so it
 * matches the terminal pane (#2156). The mod draws a due release's label in bold; the browser used to drop it. The pane is the right column's `mod`
 * tab, at `/mod/` (#2182). The status row sits in the page's top row (#2181).
 */
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { freeReviewPort, serveReview } from '../../../review-server.ts';

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string) => serveReview(cwd);

const openSite = async (release: { due: boolean }) => {
  const cwd = gitRepo();
  freeReviewPort(cwd);
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const snapshot = { builtAt: new Date().toISOString(), main: { state: 'STOP' }, release, issues: [] };
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: snapshot, settings: {}, agents: [] }) }),
  );
  await page.goto(new URL('mod/', url).href);
  return page;
};

const releaseWeight = async (page: Page, text: string) => {
  const label = page.locator('header.status-bar .status-row button', { hasText: text }).locator('span');
  await label.waitFor({ timeout: 15_000 });
  return Number(await label.evaluate(element => getComputedStyle(element).fontWeight));
};

/** A due release's label is bold, as the mod draws it, and a release not yet due stays at normal weight. */
test.skip('The review site draws the pane look bold text in bold', async () => {
  expect(await releaseWeight(await openSite({ due: true }), 'release due')).toBeGreaterThanOrEqual(700);
  expect(await releaseWeight(await openSite({ due: false }), 'release')).toBeLessThan(700);
}, 60_000);

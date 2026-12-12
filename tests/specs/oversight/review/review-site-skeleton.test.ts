/**
 * While a review site tab waits for its data, it draws grey placeholders in the shape of its cards and charts (#3326).
 * On a real repository `/api/analytics` took 21 seconds, and the analytics tab stayed a blank page all that time, which
 * read as broken. The specs hold the tab's reads in the browser, so the wait lasts as long as they need.
 */
import { type Browser, chromium, type Route } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';
import { freeReviewPort, serveReview } from '../../../review-server.ts';

const WAIT_MS = 20_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

let site: string;
beforeAll(async () => {
  const cwd = gitRepo();
  freeReviewPort(cwd);
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('state/red'), GH_TOKEN: 'gho_review' });
  site = await serveReview(cwd, env);
});

const open = async () => {
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  return { url: site, page };
};

/** Each tab with slow data shows its shape at once, never a blank page. */
describe.skip('Skeleton placeholders while a tab loads', () => {
  /**
   * A direct load of `/system/` whose read has not answered shows a throughput card with a placeholder for each of
   * its five charts, lead (#3210) and the queue's (#3245) among them, and a tokens card. Once the read answers, the
   * placeholders give way to the real cards.
   */
  test('The system tab shows skeleton cards and charts until its data arrives', async () => {
    const { url, page } = await open();
    const held: Route[] = [];
    await page.route('**/api/analytics', route => {
      held.push(route);
    });
    await page.goto(new URL('/system/', url).href);

    const skeleton = page.locator('#system .skeleton');
    await skeleton.waitFor({ timeout: WAIT_MS });
    expect(await skeleton.getAttribute('aria-busy')).toBe('true');
    expect(await skeleton.locator('.card').count()).toBe(2);
    expect(await skeleton.locator('.bone.chart').count()).toBe(5);

    await expect.poll(() => held.length, { timeout: WAIT_MS }).toBeGreaterThan(0);
    for (const route of held.splice(0)) {
      await route.continue();
    }
    await page.locator('#system section.card.tokens').waitFor({ timeout: WAIT_MS });
    expect(await skeleton.count()).toBe(0);
  }, 90_000);

  /** A direct load of `/trains` whose reads have not answered shows placeholder lanes, not a blank board. */
  test('The trains tab shows skeleton lanes until its first view arrives', async () => {
    const { url, page } = await open();
    const held: Route[] = [];
    await page.route(/\/api\/(?:system|machines)/, route => {
      held.push(route);
    });
    await page.goto(new URL('/trains', url).href);

    const skeleton = page.locator('#trains .skeleton');
    await skeleton.waitFor({ timeout: WAIT_MS });
    expect(await skeleton.getAttribute('aria-busy')).toBe('true');
    expect(await skeleton.locator('.bone').count()).toBeGreaterThan(0);
  }, 90_000);
});

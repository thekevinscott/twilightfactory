/**
 * The review site's right pane has its own tabs, `mod`, `review`, `files`, `system` and `analytics` (#2866), in its top row, with the
 * selected tab's content below them (#2182). The tabs left the page header for the pane, so switching tabs redraws
 * only the pane and the chat column beside it stays as it was.
 */
import { type Browser, chromium, type Page } from 'playwright-core';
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

const SNAPSHOT = {
  builtAt: new Date().toISOString(),
  main: { state: 'STOP' },
  issues: [{ number: 5, title: 'Agent at it', state: 'open', status: 'WORKING' }],
};

// The loop is stubbed at the browser, so the mod tab reads this snapshot.
const openSite = async (at = '') => {
  const cwd = gitRepo();
  freeReviewPort(cwd);
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: SNAPSHOT, settings: {}, agents: [] }) }),
  );
  await page.goto(new URL(at, url).href);
  return page;
};

const tabs = (page: Page) => page.locator('section.pane[aria-label="tf"] > nav.pages');

const current = (page: Page) => tabs(page).locator('a[aria-current="page"]').textContent();

/** The tabs are the pane's top row, in Kevin's order, and the old page header with its own links is gone. */
test("The tf pane's top row holds the mod, review, files, system and analytics tabs", async () => {
  const page = await openSite();
  await tabs(page).waitFor({ timeout: WAIT_MS });
  expect(await tabs(page).locator('a').allInnerTexts()).toEqual(['mod', 'review', 'files', 'system', 'analytics']);
  expect(await page.evaluate(() => document.querySelector('section.pane')?.firstElementChild?.matches('nav.pages'))).toBe(true);
  expect(await page.locator('.masthead').count()).toBe(0);
  expect(await current(page)).toBe('review');
}, 60_000);

/**
 * Each tab draws its content inside the pane, below the tabs, and names itself in the URL. A tab change loads no new
 * page, so a draft in the chat's box survives it.
 */
test('Switching tabs draws each one in the pane and leaves the chat as it was', async () => {
  const page = await openSite();
  const pane = page.locator('section.pane[aria-label="tf"]');
  await tabs(page).waitFor({ timeout: WAIT_MS });
  await page.getByRole('textbox', { name: 'message' }).fill('a draft');
  await page.evaluate(() => Object.assign(globalThis, { tfStayed: true }));

  const select = async (name: string, pathname: string, content: string) => {
    await tabs(page).getByRole('link', { name, exact: true }).click();
    await pane.locator(content).waitFor({ timeout: WAIT_MS });
    expect(new URL(page.url()).pathname).toBe(pathname);
    expect(await current(page)).toBe(name);
  };

  await select('mod', '/mod/', '.mod-pane .issue-row[data-number="5"]');
  expect(await pane.locator('#reviews').isVisible()).toBe(false);
  await select('system', '/system/', '#system');
  expect(await pane.locator('.mod-pane').isVisible()).toBe(false);
  await select('files', '/files/', '#workbench');
  expect(await pane.locator('#system').isVisible()).toBe(false);
  await select('review', '/', '#reviews');
  expect(await pane.locator('#workbench').isVisible()).toBe(false);

  expect(await page.evaluate(() => (globalThis as { tfStayed?: boolean }).tfStayed === true)).toBe(true);
  expect(await page.getByRole('textbox', { name: 'message' }).inputValue()).toBe('a draft');
}, 60_000);

/** A link to a tab opens the site with that tab selected, so the browser's back button and shared links work. */
test('Opening a tab by its URL selects that tab', async () => {
  const page = await openSite('mod/');
  await page.locator('section.pane .mod-pane .issue-row[data-number="5"]').waitFor({ timeout: WAIT_MS });
  expect(await current(page)).toBe('mod');
  expect(await page.locator('#reviews').isVisible()).toBe(false);
}, 60_000);

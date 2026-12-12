/**
 * The review site's mod pane opens what the terminal pane can only show as a link (#2107), part of the epic that makes
 * the site a browser copy of Claude Code with the pane. An issue opens in the pane's own issue view, as a row does
 * (#2119); anything else, such as a pull request or a run on GitHub, is a real link that opens in a new tab.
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

let url: string;
beforeAll(async () => {
  const cwd = gitRepo();
  freeReviewPort(cwd);
  url = await serveReview(cwd);
});

const ISSUE_URL = 'https://github.com/o/r/issues/8';
const RUN_URL = 'https://github.com/o/r/actions/runs/99';

// A snapshot as tf's loop answers /pane, with one pull request on an issue and a failure line that names two targets.
const SNAPSHOT = {
  builtAt: new Date().toISOString(),
  main: { state: 'STOP', label: 'passing', tone: 'green' },
  issues: [{ number: 8, title: 'Tests failed', url: ISSUE_URL, state: 'open', status: 'TESTS_FAILED', pullRequests: [13] }],
  failureDetail: `tf state failed on https://github.com/o/r/issues/42 see ${RUN_URL}`,
};

// The loop is stubbed at the browser, so the page reads exactly this snapshot.
const openSite = async () => {
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: SNAPSHOT, settings: {}, agents: [] }) }),
  );
  await page.goto(new URL('mod/', url).href);
  return page;
};

/** The site has no pull request page, so a row's pull request is a link to it on GitHub, opened in a new tab. */
test.skip('The mod pane links a row pull request to GitHub in a new tab', async () => {
  const page = await openSite();
  const link = page.locator('.mod-pane .issue-row[data-number="8"] .pr a');
  await link.waitFor({ timeout: WAIT_MS });
  expect(await link.textContent()).toBe('#13');
  expect(await link.getAttribute('href')).toBe('https://github.com/o/r/pull/13');
  expect(await link.getAttribute('target')).toBe('_blank');
}, 60_000);

/**
 * The pane's error rows draw a failure's text as the terminal's do, under ERROR. An issue it names opens in the pane's
 * issue view, in place of the list; a run, which has no view on the site, is a real link in a new tab.
 */
test.skip('The mod pane failure rows open an issue inline and a run as a real link', async () => {
  const page = await openSite();
  const rows = page.locator('.mod-pane .failure-rows');
  await rows.waitFor({ timeout: WAIT_MS });
  expect(await rows.locator('.heading').textContent()).toBe('ERROR');
  const issue = rows.locator('a', { hasText: 'https://github.com/o/r/issues/42' });
  expect(await issue.getAttribute('target')).toBeNull();
  const run = rows.locator('a', { hasText: RUN_URL });
  expect(await run.getAttribute('href')).toBe(RUN_URL);
  expect(await run.getAttribute('target')).toBe('_blank');
  const before = page.url();
  await issue.click();
  await page.locator('.mod-pane .issue-view').waitFor({ timeout: WAIT_MS });
  expect(page.url()).toBe(before);
  expect(await page.locator('.mod-pane .failure-rows').count()).toBe(0);
}, 60_000);

/**
 * The review site's tf pane polls the loop every few seconds. A poll that brings nothing new must leave the pane alone,
 * so a text selection in an open issue and a focused row survive it. Seen in the browser: a selection in an open issue
 * went to nothing after one poll, and a focused row lost focus, because each poll rewrote the pane (#2249).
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

const SNAPSHOT = {
  builtAt: new Date().toISOString(),
  main: { state: 'STOP' },
  issues: [
    { number: 5, title: 'Agent at it', state: 'open', status: 'WORKING' },
    { number: 6, title: 'Nobody yet', state: 'open', status: 'UNCLAIMED', pullRequests: [] },
  ],
};

const STILL = { ...SNAPSHOT, issues: SNAPSHOT.issues.map(issue => ({ ...issue, status: 'UNCLAIMED' })) };

const detail = (number: number) => ({
  number,
  title: 'Nobody yet',
  url: `https://github.com/thekevinscott/twilightfactory/issues/${number}`,
  state: 'open',
  author: 'thekevinscott',
  labels: [],
  body: 'A body long enough to select some of its text.',
  comments: [],
});

// The loop is stubbed at the browser, so every poll answers the same snapshot and issue; the counts say how many it made.
// The site opens on the mod tab, since the review tab is its default (#2182).
const openSite = async (snapshot = SNAPSHOT) => {
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const polls = { pane: 0, issue: 0 };
  await page.route('**/api/pane*', route => {
    polls.pane += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: snapshot, settings: {}, agents: [] }) });
  });
  await page.route('**/api/issue?*', route => {
    polls.issue += 1;
    const number = Number(new URL(route.request().url()).searchParams.get('number'));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(detail(number)) });
  });
  await page.goto(new URL('mod/', url).href);
  await page.locator('.mod-pane .issue-row[data-number="6"]').waitFor({ timeout: WAIT_MS });
  return { page, polls };
};

const pane = (page: Page) => page.locator('section.pane[aria-label="tf"] .mod-pane');

/** Text selected in an open issue's body stays selected through the poll that reads the same issue again. */
test.skip('A poll that brings nothing new keeps the text selected in an open issue', async () => {
  const { page, polls } = await openSite();
  // A click on the row opens it (#2647).
  await pane(page).locator('.issue-row[data-number="6"] .title').click();
  await pane(page).locator('.issue-view .markdown p').waitFor({ timeout: WAIT_MS });
  await page.evaluate(() => {
    const body = document.querySelector('.mod-pane .issue-view .markdown p');
    const range = document.createRange();
    range.selectNodeContents(body as Node);
    const selection = globalThis.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  const selected = await page.evaluate(() => globalThis.getSelection()?.toString().length ?? 0);
  expect(selected).toBeGreaterThan(0);

  const from = polls.issue;
  await expect.poll(() => polls.issue, { timeout: WAIT_MS, interval: 100 }).toBeGreaterThanOrEqual(from + 2);
  expect(await page.evaluate(() => globalThis.getSelection()?.toString().length ?? 0)).toBe(selected);
}, 60_000);

/** A row focused with Tab keeps its focus through a poll, so the next Enter still opens that row. */
test.skip('A poll that brings nothing new keeps focus on the focused row', async () => {
  const { page, polls } = await openSite();
  await pane(page).locator('.issue-row[data-number="6"]').focus();
  expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.number)).toBe('6');

  const from = polls.pane;
  await expect.poll(() => polls.pane, { timeout: WAIT_MS, interval: 100 }).toBeGreaterThanOrEqual(from + 2);
  expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.number)).toBe('6');
}, 60_000);

/** The simplest form of the two above: with no agent at work and nothing new, a poll changes nothing in the pane. */
test.skip('A poll that brings nothing new makes no change to the pane', async () => {
  const { page, polls } = await openSite(STILL);
  await page.evaluate(() => {
    const record = globalThis as unknown as { paneChanges: number };
    record.paneChanges = 0;
    new MutationObserver(changes => {
      record.paneChanges += changes.length;
    }).observe(document.querySelector('.mod-pane') as Node, { childList: true, subtree: true, characterData: true, attributes: true });
  });

  const from = polls.pane;
  await expect.poll(() => polls.pane, { timeout: WAIT_MS, interval: 100 }).toBeGreaterThanOrEqual(from + 2);
  expect(await page.evaluate(() => (globalThis as unknown as { paneChanges: number }).paneChanges)).toBe(0);
}, 60_000);

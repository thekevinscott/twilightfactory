/**
 * The review site's mod pane opens the review deck in its own column (#2106), part of the epic that makes the site a
 * browser copy of Claude Code with tf's pane. In the terminal the pane's review button shows the site's URL; in the
 * browser the same button opens the deck right there: one card at a time, previous and next, and back to the list.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string) => {
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  onTestFinished(() => {
    child.kill('SIGKILL');
  });
  return new Promise<string>((resolve, reject) => {
    let out = '';
    child.stdout?.on('data', chunk => {
      out += String(chunk);
      if (out.includes('\n')) {
        resolve(out.split('\n')[0] ?? '');
      }
    });
    child.on('exit', code => reject(new Error(`review-server exited ${code} before printing a URL`)));
  });
};

const SNAPSHOT = {
  builtAt: new Date().toISOString(),
  main: { state: 'STOP' },
  issues: [{ number: 5, title: 'Agent at it', state: 'open', status: 'WORKING' }],
};

const flag = (hash: string, level: number, text: string) => ({
  hash,
  target: 'pr',
  level,
  source: 'issue #2106',
  html: `<p>${text}</p>`,
  images: [],
});

// Listed out of order, so the deck's own order (by level) shows.
const REVIEWS = [flag('bbbb', 2, 'A guess made alone.'), flag('aaaa', 0, 'Changes a machine.')];

// The loop is stubbed at the browser, so the pane reads exactly this snapshot and these review files.
const openSite = async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/state*', route => route.fulfill(json(SNAPSHOT)));
  await page.route('**/api/reviews', route => route.fulfill(json(REVIEWS)));
  await page.route('**/api/reviews/*/diff', route => route.fulfill(json({ files: [], merge: null })));
  await page.route('**/api/reviews/*/pull-request', route => route.fulfill(json({ error: 'none' }, 404)));
  await page.goto(url);
  return page;
};

/**
 * The pane's review button swaps its status row and issue list for the deck: back, previous and next, and one card,
 * in the deck's order. Stepping stops at either end, and back returns to the list.
 */
test("The mod pane's review button opens the review deck in the pane, with deck navigation and back to the list", async () => {
  const page = await openSite();
  const pane = page.locator('.chat .mod-pane');
  await pane.locator('.issue-row[data-number="5"]').waitFor({ timeout: WAIT_MS });

  await pane.locator('.status-row').getByRole('button', { name: 'review', exact: true }).click();
  const deck = pane.locator('.review-deck');
  await deck.locator('article.card', { hasText: 'Changes a machine.' }).waitFor({ timeout: WAIT_MS });
  expect(await pane.locator('.status-row').count()).toBe(0);
  expect(await pane.locator('.issue-row').count()).toBe(0);
  expect(await deck.locator('article.card').count()).toBe(1);

  const previous = deck.getByRole('button', { name: 'previous' });
  const next = deck.getByRole('button', { name: 'next' });
  expect(await previous.isDisabled()).toBe(true);
  await next.click();
  await deck.locator('article.card', { hasText: 'A guess made alone.' }).waitFor({ timeout: WAIT_MS });
  expect(await next.isDisabled()).toBe(true);
  await previous.click();
  await deck.locator('article.card', { hasText: 'Changes a machine.' }).waitFor({ timeout: WAIT_MS });

  await deck.getByRole('button', { name: '← back' }).click();
  await pane.locator('.issue-row[data-number="5"]').waitFor({ timeout: WAIT_MS });
  expect(await pane.locator('.review-deck').count()).toBe(0);
  expect(await pane.locator('.status-row').count()).toBe(1);
}, 60_000);

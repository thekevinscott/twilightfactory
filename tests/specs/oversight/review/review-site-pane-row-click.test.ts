/**
 * In the browser, a click on an issue row in the review site's mod tab opens that issue's view, the same one Enter
 * opens. Kevin found a click did nothing he could see, since it only rang the row as the terminal mod does (#2245,
 * #2647). Links inside the row, such as the pull request number, keep going to their own targets.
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
  repo: 'o/r',
  main: { state: 'STOP' },
  issues: [
    { number: 9, title: 'Has a pull request', state: 'open', status: 'PR', pullRequests: [13] },
    { number: 6, title: 'Nobody yet', state: 'open', status: 'UNCLAIMED', pullRequests: [] },
  ],
};

const detail = (number: number) => ({
  number,
  title: number === 9 ? 'Has a pull request' : 'Nobody yet',
  url: `https://github.com/o/r/issues/${number}`,
  state: 'open',
  author: 'thekevinscott',
  labels: [],
  body: `Body of ${number}.`,
  comments: [],
});

// The loop is stubbed at the browser, and GitHub too, so the pull request link's new tab loads a stub page.
const openSite = async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: SNAPSHOT, settings: {}, agents: [], live: [] }) }),
  );
  await page.route('**/api/issue?*', route => {
    const number = Number(new URL(route.request().url()).searchParams.get('number'));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(detail(number)) });
  });
  await page.context().route('https://github.com/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>github</p>' }));
  await page.goto(new URL('mod/', url).href);
  await page.locator('.mod-pane .issue-row[data-number="9"]').waitFor({ timeout: WAIT_MS });
  return page;
};

const pane = (page: Page) => page.locator('section.pane[aria-label="tf"] .mod-pane');

/** A click on #9's row opens #9's issue view in the pane, as Enter does. */
test("A click on an issue row opens that issue's view", async () => {
  const page = await openSite();
  await pane(page).locator('.issue-row[data-number="9"] .title').click();
  const heading = pane(page).locator('.issue-view h2');
  await heading.waitFor({ timeout: WAIT_MS });
  expect(await heading.textContent()).toBe('#9 Has a pull request');
  expect(await pane(page).locator('.issue-row').count()).toBe(0);
}, 60_000);

/** A click on the pull request link in #9's row opens the pull request on GitHub and leaves the list in the pane. */
test("A click on an issue row's pull request link does not open the issue view", async () => {
  const page = await openSite();
  const popup = page.waitForEvent('popup', { timeout: WAIT_MS });
  await pane(page).locator('.issue-row[data-number="9"] .pr a').click();
  expect((await popup).url()).toBe('https://github.com/o/r/pull/13');
  expect(await pane(page).locator('.issue-view').count()).toBe(0);
  expect(await pane(page).locator('.issue-row').count()).toBe(2);
}, 60_000);

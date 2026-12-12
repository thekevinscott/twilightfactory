/**
 * The review site's first page load on a server that just started is as fast as the loads after it (#2884). The site
 * is served by a dev server that compiled each file the first time the browser asked for it, so the first load waited
 * on compiling and a spec's bounded wait for the page could run out on a busy runner (#2869). The number here is the
 * server's own: the time it took to start answering each of the page's requests, summed, with tf's loop stubbed in the
 * browser.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

// The second load's own number varies by a few tens of ms between runs; compiling on the first load cost hundreds.
const SLACK_MS = 100;
const WAIT_MS = 15_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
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

// Loads the mod tab in a fresh context, so no load reads another's HTTP cache, and sums the ms the server took to start
// answering each request the page made by the time it loaded and drew its first row.
const serverTime = async (url: string) => {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => context.close());
  const page = await context.newPage();
  const issues = [{ number: 1, title: 'title 1', state: 'open', status: 'UNCLAIMED', pullRequests: [] }];
  const state = { builtAt: new Date().toISOString(), main: { state: 'GO', label: 'tests due', tone: 'blue' }, issues };
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state, settings: {}, agents: [] }) }),
  );
  let total = 0;
  page.on('requestfinished', request => {
    const { requestStart, responseStart } = request.timing();
    if (!request.url().includes('/api/') && requestStart >= 0 && responseStart >= requestStart) {
      total += responseStart - requestStart;
    }
  });
  await page.goto(new URL('mod/', url).href);
  await page.locator('.mod-pane .issue-row[data-number="1"]').waitFor({ timeout: WAIT_MS });
  return Math.round(total);
};

/** The page's first load waits on its server no longer than its second does, give or take 100 ms (#2884). */
test.skip(`The first page load on a new review server is within ${SLACK_MS}ms of the next`, { timeout: 120_000 }, async () => {
  const url = await serve();
  const first = await serverTime(url);
  const second = await serverTime(url);
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`review server time in ms: first load ${first}, second load ${second} (slack ${SLACK_MS})`);
  expect(first, "ms the server took to answer the first load's requests").toBeLessThanOrEqual(second + SLACK_MS);
});

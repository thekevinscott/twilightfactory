/**
 * How fast the mod tab's issue board shows its cards (#2874). Kevin: "board takes too long to load." The board (#2689)
 * sat on "loading…" until the loop answered which pull requests ride a train, while the table shows at once. The loop
 * is stubbed in the browser, with its train read slow as a busy loop's is, so the number is the page's own.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

// Every pane shows its first content within half a second (#2315).
const BUDGET_MS = 500;
const SLOW_SYSTEM_MS = 5000;
const WAIT_MS = 30_000;
const REPO = 'https://github.com/thekevinscott/twilightfactory';

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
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
  issues: Array.from({ length: 40 }, (_, i) => ({
    number: i + 1,
    title: `Issue ${i + 1}`,
    state: 'open',
    status: i % 3 === 0 ? 'PR' : 'UNCLAIMED',
    ...(i % 3 === 0 ? { pullRequests: [100 + i] } : {}),
  })),
  iceboxed: [{ number: 50, title: 'Parked', state: 'open', status: 'UNCLAIMED', iceboxed: true }],
};

const SYSTEM = {
  lanes: [{ branch: 'train', number: 90, url: `${REPO}/pull/90`, state: 'testing', riders: [{ number: 100, title: 'Issue 1', url: `${REPO}/pull/100` }] }],
  apart: [],
};

/**
 * The board's cards show within 500 ms of the click on its toggle, while the loop takes seconds to say which pull
 * requests ride a train. The table needs no such read, so the board shouldn't wait on it either (#2874).
 */
test(`The board shows its cards within ${BUDGET_MS}ms of the click, while the train read is slow`, { timeout: 120_000 }, async () => {
  const url = await serve();
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => context.close());
  const page = await context.newPage();
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: SNAPSHOT, settings: {}, agents: [] }) }),
  );
  await page.route('**/api/system*', async route => {
    await new Promise(resolve => {
      setTimeout(resolve, SLOW_SYSTEM_MS);
    });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SYSTEM) }).catch(() => undefined);
  });
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (document.querySelector('.board-card')) {
        observer.disconnect();
        requestAnimationFrame(() => {
          (globalThis as unknown as { drawn: number }).drawn = performance.now();
        });
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await page.goto(new URL('mod/', url).href);
  const pane = page.locator('section.pane[aria-label="tf"] .mod-pane');
  await pane.locator('.issue-row[data-number="1"]').waitFor({ timeout: WAIT_MS });
  const toggle = pane.locator('button[data-layout="board"]');
  await page.evaluate(() => {
    document.addEventListener('click', () => Object.assign(globalThis, { clicked: performance.now() }), { capture: true, once: true });
  });
  await toggle.click();
  const drawn = (await (
    await page.waitForFunction(() => (globalThis as unknown as { drawn?: number }).drawn, undefined, { timeout: WAIT_MS })
  ).jsonValue()) as number;
  const took = Math.round(drawn - (await page.evaluate(() => (globalThis as unknown as { clicked: number }).clicked)));
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`board first cards in ms: ${took} (budget ${BUDGET_MS})`);
  expect(took, 'ms from the click on the board toggle to its first cards').toBeLessThanOrEqual(BUDGET_MS);
});

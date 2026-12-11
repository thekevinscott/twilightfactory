/**
 * First-paint budgets for the review site's chat and system tab (#2315). Kevin: "every pane should load in < .5s". The
 * mod pane, review and files tabs have budgets of their own (review-long-chat, review-list, files-tab); these two had
 * none. Each answer from tf's loop is stubbed in the browser, so the number is the page's own: its server, its scripts
 * and its drawing. How fast the loop answers /system is system-tab.test.ts's budget (#2268).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const BUDGET_MS = 500;
const WAIT_MS = 30_000;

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
    let err = '';
    child.stderr?.on('data', chunk => {
      err += String(chunk);
    });
    child.stdout?.on('data', chunk => {
      out += String(chunk);
      if (out.includes('\n')) {
        resolve(out.split('\n')[0] ?? '');
      }
    });
    child.on('exit', code => reject(new Error(`review-server exited ${code} before printing a URL: ${err}`)));
  });
};

// A session of 40 turns, as tf's loop streams the latest of a chat. The stream asks the page not to reconnect.
const chat = () => {
  const turns = Array.from({ length: 40 }, (_, i) => ({ at: 1000 + i, role: i % 2 === 0 ? 'user' : 'assistant', text: `${i} A turn of the chat.` }));
  const events = turns.map(turn => `event: turn\ndata: ${JSON.stringify(turn)}\n\n`).join('');
  return `retry: 600000\n\nevent: reset\ndata: {}\n\n${events}`;
};

const SYSTEM = {
  lanes: [
    {
      branch: 'train',
      number: 20,
      url: 'https://github.com/thekevinscott/twilightfactory/pull/20',
      state: 'in progress',
      riders: [{ number: 11, title: 'First rider', url: 'https://github.com/thekevinscott/twilightfactory/pull/11', issue: null }],
    },
  ],
  apart: [],
  main: { label: 'passing', tone: 'green' },
};

// A fresh page with every loop read stubbed. Every visit opens a new context, so none reads another's HTTP cache.
const stubbedPage = async () => {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => context.close());
  const page = await context.newPage();
  const body = chat();
  await page.route('**/api/chat/stream*', route =>
    route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body }),
  );
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: { issues: [] }, settings: {}, agents: [] }) }),
  );
  await page.route('**/api/reviews', route => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
  await page.route('**/api/system', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SYSTEM) }));
  return page;
};

// Records, on the page's own clock, the first frame after `selector` appears. Set before the page loads, so nothing
// drawn before the test starts polling is missed.
const watch = (page: Page, selector: string) =>
  page.addInitScript(watched => {
    const observer = new MutationObserver(() => {
      if (document.querySelector(watched)) {
        observer.disconnect();
        requestAnimationFrame(() => {
          (globalThis as unknown as { drawn: number }).drawn = performance.now();
        });
      }
    });
    observer.observe(document, { childList: true, subtree: true });
  }, selector);

const drawnAt = async (page: Page) => {
  const drawn = await page.waitForFunction(() => (globalThis as unknown as { drawn?: number }).drawn, undefined, { timeout: WAIT_MS });
  return (await drawn.jsonValue()) as number;
};

/** The chat's first turn shows within 500 ms of the page starting to load, on a server that just started (#2315). */
test(`The chat shows its first turn within ${BUDGET_MS}ms of the page loading`, { timeout: 120_000 }, async () => {
  const url = await serve();
  const page = await stubbedPage();
  await watch(page, '.chat-log .message');
  await page.goto(url);
  const took = Math.round(await drawnAt(page));
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`chat first turn in ms: ${took} (budget ${BUDGET_MS})`);
  expect(took, 'ms from the page loading to the chat first turn').toBeLessThanOrEqual(BUDGET_MS);
});

/** The system tab draws its first train within 500 ms of the click on its tab (#2315). */
test(`The system tab draws its first train within ${BUDGET_MS}ms of the click`, { timeout: 120_000 }, async () => {
  const url = await serve();
  const page = await stubbedPage();
  await watch(page, '#system .lane');
  await page.goto(url);
  const tab = page.getByRole('link', { name: 'system' });
  await tab.waitFor();
  await page.evaluate(() => {
    document.addEventListener('click', () => Object.assign(globalThis, { clicked: performance.now() }), { capture: true, once: true });
  });
  await tab.click();
  const drawn = await drawnAt(page);
  const took = Math.round(drawn - (await page.evaluate(() => (globalThis as unknown as { clicked: number }).clicked)));
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`system tab first train in ms: ${took} (budget ${BUDGET_MS})`);
  expect(took, 'ms from the click on the system tab to its first train').toBeLessThanOrEqual(BUDGET_MS);
});

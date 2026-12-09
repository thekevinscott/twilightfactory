/**
 * The review page's paint budget with a long chat (#2247, #2293). On 2026-12-09 the pane's first row took 17 to 19 s to
 * appear while the page replayed a long session's transcript. The pane's list and the first review card draw within 2 s
 * of load, however long the chat is. It runs alone on its own runner (SUITE=budget), so other specs' load doesn't move
 * the number; tests/specs/twilight-factory/review/review-site-long-chat.test.ts checks the same page without a clock.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const BUDGET_MS = 2000;
const WAIT_MS = 30_000;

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
  main: { state: 'GO', label: 'passing', tone: 'green' },
  issues: [
    { number: 5, title: 'Agent at it', state: 'open', status: 'WORKING' },
    { number: 6, title: 'Nobody yet', state: 'open', status: 'UNCLAIMED' },
  ],
};

const REVIEW = {
  hash: 'abcd1234',
  target: 'pr',
  commit: null,
  file: null,
  line: null,
  level: 2,
  html: '<p>A guess made alone.</p>',
  source: 'issue #2247',
  created: '2026-12-09T10:00:00.000Z',
  images: [],
  reviewed: false,
  reviewedBy: null,
  reviewedOn: null,
  pending: false,
};

// A long session as tf's loop streams it: 800 turns of about 1 KB each, near 800 KB in all. The stream asks the page
// not to reconnect within the test, so it replays once.
const longChat = () => {
  const text = 'A long answer that goes on. '.repeat(36);
  const turns = Array.from({ length: 800 }, (_, i) => ({ at: 1000 + i, role: i % 2 === 0 ? 'user' : 'assistant', text: `${i} ${text}` }));
  const events = turns.map(turn => `event: turn\ndata: ${JSON.stringify(turn)}\n\n`).join('');
  return `retry: 600000\n\n: tf\n\nevent: reset\ndata: {}\n\n${events}`;
};

/**
 * With an 800 KB chat streamed in, the first issue row and the first review card each paint within 2 s of the page
 * starting to load. Each time is taken on the page's own clock at the first frame after it appears, so a main thread
 * busy with the chat counts against it. Soft asserts report both numbers when one fails.
 */
test('The review site draws the pane and the first card within 2 s however long the chat is', async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  const url = await serve(cwd);
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const chat = longChat();
  await page.route('**/api/chat/stream*', route =>
    route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: chat }),
  );
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: SNAPSHOT, settings: {}, agents: [] }) }),
  );
  await page.route('**/api/reviews', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([REVIEW]) }));
  await page.addInitScript(() => {
    const seen: Record<string, number> = {};
    (globalThis as unknown as { drawn: Record<string, number> }).drawn = seen;
    const watch = (name: string, selector: string) => {
      const observer = new MutationObserver(() => {
        if (document.querySelector(selector)) {
          observer.disconnect();
          requestAnimationFrame(() => {
            seen[name] = performance.now();
          });
        }
      });
      observer.observe(document, { childList: true, subtree: true });
    };
    watch('row', '.mod-pane .issue-row');
    watch('card', '#reviews article.card');
  });
  await page.goto(url);
  await page.locator('.chat-log .message').filter({ hasText: /^799 / }).waitFor({ state: 'attached', timeout: WAIT_MS });
  await page.locator('.mod-pane .issue-row[data-number="6"]').waitFor({ timeout: WAIT_MS });
  await page.locator('#reviews article.card').waitFor({ timeout: WAIT_MS });
  await expect.poll(() => page.evaluate(() => Object.keys((globalThis as unknown as { drawn: object }).drawn).length), { timeout: WAIT_MS }).toBe(2);
  const drawn = await page.evaluate(() => (globalThis as unknown as { drawn: { row: number; card: number } }).drawn);
  // biome-ignore lint/suspicious/noConsole: the CI log keeps the numbers, so the limit can be ratcheted from them.
  console.log(`review page with an 800-turn chat, first paint in ms: row ${Math.round(drawn.row)}, card ${Math.round(drawn.card)} (budget ${BUDGET_MS})`);
  expect.soft(drawn.row).toBeLessThan(BUDGET_MS);
  expect.soft(drawn.card).toBeLessThan(BUDGET_MS);
}, 90_000);

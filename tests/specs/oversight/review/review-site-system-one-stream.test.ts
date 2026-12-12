/**
 * The review site has one live stream of tf's system, `/api/machines` (#2533). The system tab follows it rather than a
 * stream of its own: each event carries the machines and the tab's view beside them, and the old `/api/system/stream`
 * is gone (#2701).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;
const REPO = 'https://github.com/thekevinscott/twilightfactory';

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

const queuedOne = (number: number) => ({
  lanes: [],
  apart: [{ number, title: `Pull request ${number}`, url: `${REPO}/pull/${number}`, reason: 'waiting for the next train' }],
  main: { label: 'passing', tone: 'ok' },
});

/**
 * The loop is stubbed at the browser: the one-off read answers pull request 13, and `/api/machines` sends a view with
 * pull request 14. The tab shows 14, so it draws from the machines stream, and it never asks for the old stream.
 */
test.skip('The system tab follows /api/machines and asks for no second stream', async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage();
  onTestFinished(() => page.close());
  const asked: string[] = [];
  page.on('request', request => {
    asked.push(new URL(request.url()).pathname);
  });
  await page.route('**/api/system', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(queuedOne(13)) }));
  await page.route('**/api/machines', route =>
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: `retry: 300\ndata: ${JSON.stringify({ machines: [], system: queuedOne(14) })}\n\n`,
    }),
  );
  await page.goto(new URL('/trains/', url).href);

  await page.locator('section.apart li.cell[data-pull="14"]').waitFor({ timeout: WAIT_MS });
  expect(asked).not.toContain('/api/system/stream');
}, 60_000);

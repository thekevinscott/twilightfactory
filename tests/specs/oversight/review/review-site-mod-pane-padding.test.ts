/**
 * The mod tab's issue table keeps the same space on its right as on its left (#2873). Kevin saw the PR column, its
 * header and the table, graph and board toggle sit flush against the pane's right edge.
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
  main: { state: 'GO', label: 'passing', tone: 'green' },
  issues: [{ number: 8, title: 'In review', state: 'open', status: 'PR', pullRequests: [2849] }],
};

const openSite = async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: SNAPSHOT, settings: {}, agents: [], live: [] }) }),
  );
  await page.goto(new URL('mod/', url).href);
  return page;
};

/**
 * The gap from the pane's right edge to the PR cell, the PR header and the layout toggle matches the gap on the left,
 * from the line between the chat and the pane to the row's first cell.
 */
test.skip('The mod tab pads the issue table on its right as on its left', async () => {
  const page = await openSite();
  await page.locator('.mod-pane .issue-row[data-number="8"]').waitFor({ timeout: WAIT_MS });
  const gaps = await page.evaluate(() => {
    const box = (selector: string) => (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
    const pane = box('section.pane[aria-label="tf"]');
    return {
      left: Math.round(box('.mod-pane .issue-row[data-number="8"]').left - box('[data-chat-resize]').left),
      pr: Math.round(pane.right - box('.mod-pane .issue-row[data-number="8"] .pr').right),
      header: Math.round(pane.right - box('.mod-pane .list-header .pr-header').right),
      toggle: Math.round(pane.right - box('.mod-pane .pane-layouts button:last-child').right),
    };
  });
  expect(gaps).toEqual({ left: gaps.left, pr: gaps.left, header: gaps.left, toggle: gaps.left });
}, 60_000);

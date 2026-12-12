/**
 * The review site's status row runs across the top of the page (#2181), so it shows on every tab, not only once the
 * review tab has been opened. A browser that loads the files or system page first finds the row there, drawn from
 * tf's snapshot.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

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
  main: { state: 'STOP', fixing: [7], label: 'fixing #7', tone: 'orange' },
  release: { due: true },
  issues: [],
};

// Opens one of the site's pages first, with the loop's /pane stubbed at the browser.
const openPage = async (pagePath: string) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: SNAPSHOT, settings: {}, agents: [] }) }),
  );
  await page.goto(new URL(pagePath, url).href);
  return page;
};

/** Each page loaded first, before the review tab, draws the status row across its top (#2181). */
describe.skip('The status row on a page loaded first', () => {
  /** The files and system pages each show main's state, in the status dot's tooltip (#2185), in a top row above the chat and the pane. */
  test.each(['/files/', '/trains/'])(
    '%s shows the status row across the top',
    async pagePath => {
      const page = await openPage(pagePath);
      const status = page.locator('header.status-bar .status-row');
      await status.waitFor({ timeout: WAIT_MS });
      expect(await status.locator('[role="tooltip"]').textContent()).toBe('fixing #7');
      const bar = await page.locator('header.status-bar').boundingBox();
      const chat = await page.locator('.chat').boundingBox();
      expect(bar && { x: bar.x, y: bar.y, width: bar.width }).toEqual({ x: 0, y: 0, width: 1600 });
      expect(chat?.y).toBeGreaterThanOrEqual((bar?.y ?? 0) + (bar?.height ?? 0));
    },
    60_000,
  );
});

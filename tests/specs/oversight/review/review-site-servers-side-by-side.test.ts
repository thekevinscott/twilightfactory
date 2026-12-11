/**
 * Review servers started side by side, some in checkouts with a GitHub repo and some without, each draw their page.
 * Specs start many at once, and a page whose server lost its prebuilt libraries to another server never read
 * `/api/pane`, which timed out pane-blocked-nesting on a train and named the wrong pull request the culprit (#3278).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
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

const checkout = (github: boolean) => {
  const cwd = github ? gitRepo() : mkdtempSync(path.join(tmpdir(), 'tf-plain-'));
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  return cwd;
};

// Whether the page asked for the pane within the wait, which it does as soon as its modules load.
const reads = async (url: string) => {
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: { issues: [] }, settings: {}, agents: [] }) }),
  );
  const read = page.waitForResponse('**/api/pane*', { timeout: WAIT_MS }).then(
    () => 'read the pane',
    () => 'never read the pane',
  );
  await page.goto(new URL('mod/', url).href, { timeout: WAIT_MS });
  return read;
};

/** Several review servers on one machine. */
describe('Review servers side by side', () => {
  /**
   * Three with a GitHub repo and three without start together, as specs start them, a few times over, so each kind
   * starts after the other has run. Every page loads its modules and reads the pane.
   */
  test('Each page reads the pane', async () => {
    const seen: string[] = [];
    for (const _ of [1, 2, 3]) {
      const urls = await Promise.all([true, false, true, false, true, false].map(github => serve(checkout(github))));
      seen.push(...(await Promise.all(urls.map(reads))));
    }
    expect(seen).toEqual(seen.map(() => 'read the pane'));
  }, 120_000);
});

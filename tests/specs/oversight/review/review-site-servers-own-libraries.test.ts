/**
 * A review server keeps the page's prebuilt libraries to itself, so another server that builds them differently never
 * swaps them out under its page. Servers shared one copy, and one that rebuilt it while another's page loaded left that
 * page without its modules: it never read `/api/pane`, and pane-blocked-nesting timed out on trains (#3454, #3278).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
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

const serve = (env: NodeJS.ProcessEnv) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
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

// Whether a fresh page asked for the pane within the wait, which it does as soon as its modules load.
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

const other = { ...process.env, NODE_ENV: process.env.NODE_ENV === 'production' ? 'development' : 'production' };

/** Review servers on one machine, built for different environments. */
describe.skip('Review servers that build their libraries differently', () => {
  /**
   * Servers under two NODE_ENVs start together, as the mod's own server and a spec's can, and again, so each kind starts
   * after the other has built its libraries. Every page loads its modules and reads the pane.
   */
  test('Each page reads the pane', async () => {
    const seen: string[] = [];
    for (const _ of [1, 2, 3]) {
      const urls = await Promise.all([process.env, other, process.env, other].map(serve));
      seen.push(...(await Promise.all(urls.map(reads))));
    }
    expect(seen).toEqual(seen.map(() => 'read the pane'));
  }, 120_000);
});

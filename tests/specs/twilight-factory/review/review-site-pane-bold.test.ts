/**
 * The review site's copy of the mod pane draws every text style the shared pane look names, bold included, so it
 * matches the terminal pane (#2156). The mod draws a due release's label in bold; the browser used to drop it. The pane is the right column's `mod`
 * tab, at `/mod/` (#2182). The status row sits in the page's top row (#2181).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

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

const openSite = async (release: { due: boolean }) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const snapshot = { builtAt: new Date().toISOString(), main: { state: 'STOP' }, release, issues: [] };
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: snapshot, settings: {}, agents: [] }) }),
  );
  await page.goto(new URL('mod/', url).href);
  return page;
};

const releaseWeight = async (page: Page, text: string) => {
  const label = page.locator('header.status-bar .status-row button', { hasText: text }).locator('span');
  await label.waitFor({ timeout: 15_000 });
  return Number(await label.evaluate(element => getComputedStyle(element).fontWeight));
};

/** A due release's label is bold, as the mod draws it, and a release not yet due stays at normal weight. */
test('The review site draws the pane look bold text in bold', async () => {
  expect(await releaseWeight(await openSite({ due: true }), 'release due')).toBeGreaterThanOrEqual(700);
  expect(await releaseWeight(await openSite({ due: false }), 'release')).toBeLessThan(700);
}, 60_000);

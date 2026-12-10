/**
 * The review site's mod pane shows its own failed reads in its ERROR rows (#2152), as the terminal pane shows its own
 * failed `tf` reads there. The loop's snapshot never carries that text, so the browser has to set it from its /api read.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page, type Route } from 'playwright-core';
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

// The loop is stubbed at the browser, so the page's read of /api/pane answers as `answer` does.
const openSite = async (answer: (route: Route) => Promise<void>) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  await page.route('**/api/pane*', answer);
  await page.goto(new URL('mod/', url).href);
  return page;
};

/** A read the loop answers with an error shows that error's text under ERROR. */
test('The mod pane shows a failed pane read in its error rows', async () => {
  const page = await openSite(route =>
    route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'tf state exited 1: boom' }) }),
  );
  const rows = page.locator('.mod-pane .failure-rows');
  await rows.waitFor({ timeout: WAIT_MS });
  expect(await rows.locator('.heading').textContent()).toBe('ERROR');
  expect(await rows.locator('.detail').textContent()).toBe('tf state exited 1: boom');
}, 60_000);

/** A read that never reaches the loop says tf isn't running under ERROR. */
test('The mod pane shows an unreachable loop in its error rows', async () => {
  const page = await openSite(route => route.abort());
  const rows = page.locator('.mod-pane .failure-rows');
  await rows.waitFor({ timeout: WAIT_MS });
  expect(await rows.locator('.detail').textContent()).toBe("tf isn't running");
}, 60_000);

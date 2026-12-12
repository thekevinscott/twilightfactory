/**
 * The system canvas's `main` card shows main's state as tf derives it, the same one the pane shows (#2408). tf tests
 * main itself, with or without trains (#2463), so a run can fail. The card is a bare line (#3232), so the state is its
 * label.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 20_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string, env: Record<string, string | undefined>) => {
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

/** With trains off and the last run on main's head failed, the card says failing, as the pane does, not passing. */
test.skip("The main card shows a failed run on main's head without trains", async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('state/red'), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(new URL('/trains/', url).href);
  const main = page.locator('section.main');
  await main.waitFor({ timeout: WAIT_MS });
  await expect.poll(() => main.getAttribute('aria-label'), { timeout: WAIT_MS }).toBe('main: failing');
}, 90_000);

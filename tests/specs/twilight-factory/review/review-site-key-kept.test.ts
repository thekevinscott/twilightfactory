/**
 * The review site Kevin already has open keeps its write access when tf's GitHub token changes (#2623). The keyed URL
 * tf prints leaves a cookie in the browser, and a write through the site needs it. When that key came from the token,
 * a new token made every saved cookie stale, and the auto-pickup switch failed with "open the review site from the URL
 * tf prints".
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

const readJson = (file: string) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
};

/**
 * tf reads its token from the file it saves at sign-in, so rewriting that file changes the token the running loop
 * holds. The browser loaded the keyed URL under the first token; after the change, its auto-pickup switch still writes.
 */
test('The review site still takes writes after tf’s GitHub token changes', async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const config = mkdtempSync(path.join(tmpdir(), 'tf-config-'));
  const tokenFile = path.join(config, 'twilightfactory', 'github-token');
  mkdirSync(path.dirname(tokenFile), { recursive: true });
  writeFileSync(tokenFile, 'gho_first\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, {
    ...process.env,
    ...proxyEnv('review/review-files', log),
    GH_TOKEN: '',
    GITHUB_TOKEN: '',
    GH_CONFIG_DIR: mkdtempSync(path.join(tmpdir(), 'tf-gh-')),
    XDG_CONFIG_HOME: config,
  });
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(url);

  writeFileSync(tokenFile, 'gho_second\n');

  await page.locator('nav.pages').getByRole('link', { name: 'mod', exact: true }).click();
  await page.locator('header.status-bar .status-row').getByRole('button', { name: 'settings' }).click();
  const pane = page.locator('section.pane[aria-label="tf"] .mod-pane');
  const autoPickup = pane.getByRole('switch', { name: 'auto-pickup' });
  await autoPickup.waitFor({ timeout: WAIT_MS });
  await autoPickup.click();
  await expect.poll(() => readJson(path.join(cwd, '.twilightfactory', 'state.json'))['auto-pickup'], { timeout: WAIT_MS }).toBe(true);
}, 90_000);

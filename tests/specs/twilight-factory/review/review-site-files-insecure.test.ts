/**
 * The files tab renders markdown on the URL tf prints, which Kevin opens by a tailnet hostname over plain http (#2264).
 * Plain http is a secure context only on localhost, and VS Code's markdown preview is a webview, which needs one, so a
 * spec that serves on 127.0.0.1 alone never sees the blank preview he saw.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

// The first page builds VS Code's modules, so it waits longer than the other review specs.
const WAIT_MS = 60_000;
const HOST = 'tf.test';

let browser: Browser;
beforeAll(async () => {
  // The page reaches the server by a name that isn't loopback, as on a tailnet.
  browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${HOST} 127.0.0.1`] });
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

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

/** A markdown file opened through a hostname over http shows rendered, with no error on the page. */
test('A markdown file opens rendered on a non-loopback hostname over plain http', async () => {
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, 'docs'), { recursive: true });
  writeFileSync(path.join(cwd, 'docs', 'guide.md'), '# Guide\n\nSome *words*.\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'files');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const port = 45_000 + Math.floor(Math.random() * 5000);
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${port}\nallowedHosts = ["${HOST}"]\n`);
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review' });
  const printed = new URL(await serve(cwd, env));
  printed.hostname = HOST;

  const page = await browser.newPage();
  onTestFinished(() => page.close());
  const errors: string[] = [];
  page.on('pageerror', error => {
    errors.push(error.message);
  });
  await page.goto(printed.href);
  await page.goto(new URL('files/docs/guide.md', printed).href);
  expect(await page.evaluate(() => globalThis.isSecureContext)).toBe(false);
  await page.locator('.monaco-workbench').waitFor({ timeout: WAIT_MS });

  const rendered = async () => {
    for (const frame of page.frames()) {
      if (
        (await frame
          .locator('h1', { hasText: 'Guide' })
          .count()
          .catch(() => 0)) > 0
      ) {
        return frame.locator('em', { hasText: 'words' }).textContent();
      }
    }
  };
  await expect.poll(rendered, { timeout: WAIT_MS }).toBe('words');
  expect(errors).toEqual([]);
}, 120_000);

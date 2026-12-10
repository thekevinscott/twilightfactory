/**
 * A review card offers File an issue beside Mark reviewed, so Kevin can disagree with a flag from the card, and Mark
 * reviewed says what marking records (#2591). Run in Chromium against a review server that reads through tf's loop,
 * with GitHub faked by the test proxy.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;
const HASH = 'e5f6a7b8';
const COMMENT = 'tf now gives up on a test run after 30 seconds.';

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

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

// The flag is on origin/main, and origin pushes to a bare repo of the test's own, as Mark reviewed needs.
const openSite = async () => {
  const cwd = gitRepo();
  git(cwd, 'config', 'user.name', 'tf');
  git(cwd, 'config', 'user.email', 'tf@example.com');
  const dir = path.join(cwd, '.tf', 'review', HASH);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), `target = "pr"\nlevel = 2\ncomment = "${COMMENT}"\nsource = "issue #2591"\n`);
  git(cwd, 'add', '.tf');
  git(cwd, 'commit', '-q', '-m', 'flag');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const bare = mkdtempSync(path.join(tmpdir(), 'tf-review-origin-'));
  execFileSync('git', ['init', '-q', '--bare', bare]);
  git(cwd, 'config', 'remote.origin.pushurl', bare);
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-card-file-issue', log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(url);
  await page.locator('article.card', { hasText: COMMENT }).waitFor({ timeout: WAIT_MS });
  return { log, page };
};

/** File an issue opens one issue that quotes the flag and names its hash, then marks the flag reviewed. */
test('Clicking File an issue on a review card creates one issue quoting the flag and its hash, and marks the card reviewed', async () => {
  const { log, page } = await openSite();

  const file = page.getByRole('button', { name: 'File an issue' });
  expect(await file.count()).toBe(1);
  await file.click();
  await page.locator('article.card .status', { hasText: 'marked reviewed' }).waitFor({ timeout: WAIT_MS });

  const created = requestLog(loopLog(log)).filter(({ method, url }) => method === 'POST' && url.endsWith('/repos/thekevinscott/twilightfactory/issues'));
  expect(created).toHaveLength(1);
  const body = String(JSON.parse(created[0]?.body ?? '{}').body ?? '');
  expect(body).toContain(COMMENT);
  expect(body).toContain(HASH);
  expect(await page.getByRole('button', { name: 'File an issue' }).count()).toBe(0);
}, 45_000);

/** Mark reviewed carries a one-line hint: it records that Kevin has read the flag. */
test('Mark reviewed on a review card has a hint that it records the flag was read', async () => {
  const { page } = await openSite();

  const title = await page.getByRole('button', { name: 'Mark reviewed' }).getAttribute('title');
  expect(title ?? '').toMatch(/read/i);
}, 45_000);

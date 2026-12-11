/**
 * A review card offers File an issue beside Mark reviewed, so Kevin can disagree with a flag from the card, and Mark
 * reviewed says what marking records (#2591). File an issue asks what Kevin wants changed before it files (#2609).
 * Run in Chromium against a review server that reads through tf's loop, with GitHub faked by the test proxy.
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

const issuesCreated = (log: string) =>
  requestLog(loopLog(log)).filter(({ method, url }) => method === 'POST' && url.endsWith('/repos/thekevinscott/twilightfactory/issues'));

/**
 * File an issue alone files nothing: it opens a text box on the card for what Kevin wants changed, and Esc or Cancel
 * closes it, so no agent starts on an issue that holds only the flag (#2609).
 */
test('Clicking File an issue opens a text box and files nothing, and Esc or Cancel closes it', async () => {
  const { log, page } = await openSite();
  const box = page.locator('article.card textarea');

  await page.getByRole('button', { name: 'File an issue' }).click();
  expect(await box.count()).toBe(1);
  await box.press('Escape');
  await box.waitFor({ state: 'detached', timeout: WAIT_MS });

  await page.getByRole('button', { name: 'File an issue' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await box.waitFor({ state: 'detached', timeout: WAIT_MS });

  expect(issuesCreated(log)).toHaveLength(0);
  expect(await page.locator('article.card .status', { hasText: 'marked reviewed' }).count()).toBe(0);
}, 45_000);

/**
 * Submitting the box files one issue led by Kevin's text, above the quoted flag and its hash, then marks the card
 * reviewed. Submitting it empty files nothing (#2591, #2609).
 */
test('Typing in File an issue and submitting creates one issue led by that text, quoting the flag and its hash, and marks the card reviewed', async () => {
  const { log, page } = await openSite();
  const ask = 'Thirty seconds is too short for the budget specs.';

  await page.getByRole('button', { name: 'File an issue' }).click();
  await page.getByRole('button', { name: 'Submit' }).click();
  expect(await page.locator('article.card textarea').count()).toBe(1);
  await page.locator('article.card textarea').fill(ask);
  await page.getByRole('button', { name: 'Submit' }).click();
  await page.locator('article.card .status', { hasText: 'marked reviewed' }).waitFor({ timeout: WAIT_MS });

  const created = issuesCreated(log);
  expect(created).toHaveLength(1);
  const body = String(JSON.parse(created[0]?.body ?? '{}').body ?? '');
  expect(body.startsWith(ask)).toBe(true);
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

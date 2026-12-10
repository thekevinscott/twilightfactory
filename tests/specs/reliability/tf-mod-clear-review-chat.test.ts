/**
 * After /clear, the review site's chat follows the new session's transcript (#2266). /clear starts a new session in
 * the same Claude Code, so the mod points the chat at the new transcript and the page drops the old one.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const WAIT_MS = 20_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// A repo with one review file, so the review site has a card to show, and a review server port of its own.
const flaggedRepo = () => {
  const cwd = gitRepo();
  const dir = path.join(cwd, '.tf', 'review', 'aaaa');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), 'target = "pr"\nlevel = 0\ncomment = "Changes a machine."\nsource = "issue #2266"\n');
  git(cwd, 'add', '.tf');
  git(cwd, 'commit', '-q', '-m', 'flags');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  return cwd;
};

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

/**
 * Kevin types a prompt with the review page open, runs /clear, then types another. The page's chat empties of the
 * old turn and shows the new prompt, without a reload. Pins #2266: each half was covered alone, never together.
 */
test("After /clear the review site's chat shows the new session, not the old transcript", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = flaggedRepo();
  const env = { ...proxyEnv('review/session-chat', log), GH_TOKEN: 'gho_mod', XDG_RUNTIME_DIR: runtimeDir() };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/review/)).toBeVisible({ timeout: WAIT_MS });

  const url = await serve(cwd, { ...process.env, ...env });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  onTestFinished(() => page.close());
  await page.goto(url);
  await page.locator('article.card', { hasText: 'Changes a machine.' }).waitFor({ timeout: WAIT_MS });
  const chat = page.getByRole('complementary', { name: 'chat' });
  await chat.getByRole('textbox').waitFor({ timeout: WAIT_MS });

  term.submit('Before the clear');
  await chat.locator('.message.user', { hasText: 'Before the clear' }).waitFor({ timeout: WAIT_MS });
  await expect.poll(() => chat.locator('.message.assistant', { hasText: 'Heard you.' }).count(), { timeout: WAIT_MS }).toBeGreaterThan(0);

  term.write('/clear');
  await expectTerminal(term.getByText('/clear')).toBeVisible();
  term.write('\r');
  await expect.poll(() => chat.locator('.message.user', { hasText: 'Before the clear' }).count(), { timeout: WAIT_MS }).toBe(0);

  term.submit('After the clear');
  await chat.locator('.message.user', { hasText: 'After the clear' }).waitFor({ timeout: WAIT_MS });
  expect(await chat.locator('.message.user', { hasText: 'Before the clear' }).count()).toBe(0);
}, 120_000);

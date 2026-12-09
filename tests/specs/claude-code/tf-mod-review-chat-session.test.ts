/**
 * The review site's chat column is the Claude Code session that runs tf's mod (#2172). The page reads that session's
 * transcript through tf's loop and follows it as it grows, and a message sent from the page goes into the session as
 * a turn of Kevin's own, through the mod's prompt API.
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
  writeFileSync(path.join(dir, 'comment.toml'), 'target = "pr"\nlevel = 0\ncomment = "Changes a machine."\nsource = "issue #2172"\n');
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
 * Kevin types into Claude Code while the review page is open: his turn and Claude's answer show in the page's chat
 * without a reload. He then writes in the page: the message reaches the Claude Code session as his own prompt, and
 * shows in the page once the session has it.
 */
test("The review site's chat follows the mod's Claude Code session and sends into it", async ({ terminal }) => {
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
  const box = chat.getByRole('textbox');
  await box.waitFor({ timeout: WAIT_MS });

  term.submit('Hello from the terminal');
  await chat.locator('.message.user', { hasText: 'Hello from the terminal' }).waitFor({ timeout: WAIT_MS });
  await expect.poll(() => chat.locator('.message.assistant', { hasText: 'Heard you.' }).count(), { timeout: WAIT_MS }).toBeGreaterThan(0);

  await box.click();
  await box.pressSequentially('Hello from the browser');
  await box.press('Enter');
  await expectTerminal(term.getByText('Hello from the browser')).toBeVisible({ timeout: WAIT_MS });
  await chat.locator('.message.user', { hasText: 'Hello from the browser' }).waitFor({ timeout: WAIT_MS });
}, 120_000);

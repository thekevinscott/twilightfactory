/**
 * The review site's chat column behaves like Claude Code's chat (#2101): the transcript above, the prompt box pinned
 * below it, Enter sends and Shift+Enter adds a line, and turns are marked as Claude Code marks them, `>` before Kevin's
 * and `⏺` before Claude's. It still talks through `/api/chat` and keeps its log in the browser (#1628).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium, type Locator, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;

const FLAGS: Record<string, string> = {
  aaaa: 'target = "pr"\nlevel = 0\ncomment = "Changes a machine."\nsource = "issue #2101"\n',
};

// Enough earlier turns to overflow the column, so the transcript has to scroll above a pinned prompt box.
const EARLIER = Array.from({ length: 40 }, (_, at) => ({
  role: at % 2 === 0 ? 'user' : 'assistant',
  text: `Earlier turn ${at}.`,
}));

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

// A `claude` that logs each prompt it reads on stdin, then answers as `claude -p --output-format json` does.
const stubClaude = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-chat-claude-'));
  const record = path.join(dir, 'asked');
  const script = `#!/bin/sh\ninput=$(cat)\nprintf 'ARGS %s\\n%s\\n\\n' "$*" "$input" >> "${record}"\nprintf '{"type":"result","result":"Heard you.","session_id":"chat-1"}'\n`;
  writeFileSync(path.join(dir, 'claude'), script);
  chmodSync(path.join(dir, 'claude'), 0o755);
  return { dir, asked: () => (existsSync(record) ? readFileSync(record, 'utf8') : '') };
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

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const openSite = async () => {
  const cwd = gitRepo();
  for (const [hash, toml] of Object.entries(FLAGS)) {
    const dir = path.join(cwd, '.tf', 'review', hash);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'comment.toml'), toml);
  }
  git(cwd, 'add', '.tf');
  git(cwd, 'commit', '-q', '-m', 'flags');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  const { log } = await proxyRequests();
  const claude = stubClaude();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review', PATH: `${claude.dir}:${process.env.PATH}` });
  const url = await serve(cwd, env);
  const page: Page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  onTestFinished(() => page.close());
  await page.addInitScript(messages => {
    if (localStorage.getItem('tf-review-chat') === null) {
      localStorage.setItem('tf-review-chat', JSON.stringify({ messages }));
    }
  }, EARLIER);
  await page.goto(url);
  await page.locator('article.card', { hasText: 'Changes a machine.' }).waitFor({ timeout: WAIT_MS });
  return { page, claude };
};

const marker = (locator: Locator) => locator.evaluate(element => getComputedStyle(element, '::before').content);

/**
 * With a transcript longer than the column, the prompt box stays at the foot of the window and the transcript scrolls
 * above it to its latest turn. Shift+Enter adds a line without sending; Enter sends the whole message.
 */
test('The chat keeps its prompt box pinned below a scrolling transcript, and Enter sends while Shift+Enter adds a line', async () => {
  const { page, claude } = await openSite();
  const chat = page.getByRole('complementary', { name: 'chat' });
  const box = chat.getByRole('textbox');
  await box.waitFor({ timeout: WAIT_MS });

  const prompt = await box.boundingBox();
  const transcript = await chat.locator('.chat-log').boundingBox();
  expect(prompt && prompt.y + prompt.height <= 800).toBe(true);
  expect(prompt && prompt.y + prompt.height >= 800 - 120).toBe(true);
  expect(transcript && prompt && transcript.y + transcript.height <= prompt.y).toBe(true);
  await expect.poll(() => chat.locator('.chat-log').evaluate(log => log.scrollHeight - log.scrollTop - log.clientHeight), { timeout: WAIT_MS }).toBeLessThan(2);
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);

  await box.click();
  await box.pressSequentially('First line');
  await box.press('Shift+Enter');
  await box.pressSequentially('second line');
  expect(await box.inputValue()).toBe('First line\nsecond line');
  expect(claude.asked()).toBe('');

  await box.press('Enter');
  await chat.getByText('Heard you.').waitFor({ timeout: WAIT_MS });
  expect(claude.asked()).toContain('First line\nsecond line');
  expect(await box.inputValue()).toBe('');
}, 60_000);

/**
 * Claude Code marks Kevin's turns with `>` and Claude's with `⏺`, both from the same left edge, rather than as chat
 * bubbles on either side. The prompt box carries the same `>` as Claude Code's input.
 */
test('The chat marks user turns with > and assistant turns with ⏺, aligned on one edge like Claude Code', async () => {
  const { page } = await openSite();
  const chat = page.getByRole('complementary', { name: 'chat' });
  await chat.getByRole('textbox').waitFor({ timeout: WAIT_MS });

  expect(await marker(chat.locator('.message.user', { hasText: 'Earlier turn 38.' }))).toContain('>');
  expect(await marker(chat.locator('.message.assistant', { hasText: 'Earlier turn 39.' }))).toContain('⏺');
  expect(await marker(chat.locator('form'))).toContain('>');

  const user = await chat.getByText('Earlier turn 38.').boundingBox();
  const assistant = await chat.getByText('Earlier turn 39.').boundingBox();
  expect(user?.x).toBe(assistant?.x);
}, 60_000);

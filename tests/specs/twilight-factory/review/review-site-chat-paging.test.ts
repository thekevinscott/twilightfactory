/**
 * The review chat opens on a session's latest turns, read back from the end of a transcript that runs to tens of
 * megabytes (#2214). Kevin asked that the page never load the whole of it, yet still reach the session's start by
 * scrolling up, and that it draw only the turns near the viewport so it stays fast however far back it has read (#2220).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { chatSession, sessionEnv } from './chat-session.ts';

const WAIT_MS = 15_000;
const EXCHANGES = 1000;
const OUTPUT = 'x'.repeat(10_000);

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

// Kevin's prompt, a tool call with a large result, and the answer: two turns among four lines.
const exchange = (n: number) =>
  [
    { type: 'user', origin: { kind: 'human' }, message: { role: 'user', content: `Turn ${n} asks.` } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${n}`, name: 'Bash', input: { command: 'ls' } }] } },
    { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${n}`, content: OUTPUT }] } },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `Turn ${n} answers.` }] } },
  ]
    .map(line => `${JSON.stringify(line)}\n`)
    .join('');

const longTranscript = () => Array.from({ length: EXCHANGES }, (_, n) => exchange(n)).join('');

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
  const dir = path.join(cwd, '.tf', 'review', 'aaaa');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), 'target = "pr"\nlevel = 0\ncomment = "Changes a machine."\nsource = "issue #2220"\n');
  git(cwd, 'add', '.tf');
  git(cwd, 'commit', '-q', '-m', 'flags');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review', ...sessionEnv() });
  const session = chatSession(cwd, env, [], longTranscript());
  const url = await serve(cwd, env);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  onTestFinished(() => page.close());
  await page.goto(url);
  await page.locator('article.card', { hasText: 'Changes a machine.' }).waitFor({ timeout: WAIT_MS });
  const chat = page.getByRole('complementary', { name: 'chat' });
  await chat.getByText(`Turn ${EXCHANGES - 1} answers.`, { exact: true }).waitFor({ timeout: WAIT_MS });
  return { chat, session };
};

/**
 * Scrolling to the top of the chat loads the turns before the oldest one shown, page by page, until the session's
 * first turn shows. Each page keeps the turn that was at the top in place, so reading back doesn't jump.
 */
test('Scrolling the chat to the top loads earlier turns, page by page, back to the start of the session', async () => {
  const { chat } = await openSite();
  const log = chat.locator('.chat-log');
  const first = chat.getByText('Turn 0 asks.', { exact: true });

  await expect
    .poll(
      async () => {
        await log.evaluate(element => {
          element.scrollTop = 0;
        });
        return first.count();
      },
      { timeout: 90_000, intervals: [300] },
    )
    .toBe(1);
}, 150_000);

/**
 * The chat draws only the turns in or near its viewport, so a session of thousands of turns, however many pages
 * were loaded, keeps a few dozen on the page. New turns still show at the bottom.
 */
test('The chat draws only the turns near its viewport and still shows a new turn at the bottom', async () => {
  const { chat, session } = await openSite();
  const log = chat.locator('.chat-log');

  expect(await log.locator('.message').count()).toBeLessThan(60);

  session.say('assistant', 'A turn after the page opened.');
  await chat.getByText('A turn after the page opened.', { exact: true }).waitFor({ timeout: WAIT_MS });
  await expect.poll(() => log.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight), { timeout: WAIT_MS }).toBeLessThan(2);
  expect(await log.locator('.message').count()).toBeLessThan(60);
}, 120_000);

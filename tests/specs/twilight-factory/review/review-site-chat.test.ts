/**
 * The review page has a chat column on the left (#2100) that drags shut and open again (#2174), and keeps its messages across
 * cards and reloads. It talks to Claude Code in the checkout and tells it which card is open (#1628).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;

const FLAGS: Record<string, string> = {
  aaaa: 'target = "pr"\nlevel = 0\ncomment = "Changes a machine."\nsource = "issue #1628"\n',
  bbbb: 'target = "pr"\nlevel = 2\ncomment = "A guess made alone."\nsource = "issue #1628"\n',
};

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

// A `claude` that logs its arguments and its prompt on stdin, then answers as `claude -p --output-format json` does.
// It reads the prompt before it logs, so a spec that sees an ARGS line also sees its prompt.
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
  // tf's loop answers /api/chat (#1959), so the stub goes on its PATH.
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review', PATH: `${claude.dir}:${process.env.PATH}` });
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(url);
  return { page, claude };
};

// Drags the chat's border to `x`, as Kevin would with the mouse (#2174).
const drag = async (page: Page, x: number) => {
  const handle = await page.getByRole('separator', { name: 'Resize chat' }).boundingBox();
  const y = (handle?.y ?? 0) + (handle?.height ?? 0) / 2;
  await page.mouse.move((handle?.x ?? 0) + (handle?.width ?? 0) / 2, y);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 8 });
  await page.mouse.up();
};

const showing = (page: Page, text: string) => page.locator('article.card', { hasText: text }).waitFor({ timeout: WAIT_MS });

/**
 * Kevin asks about a card in the chat, so each message carries the open card's text, and later messages resume the same
 * Claude session. The column's shut state and its history survive a reload.
 */
test('The review page has a chat column on the left that drags shut and open, and keeps its messages across cards and reloads', async () => {
  const { page, claude } = await openSite();
  await showing(page, 'Changes a machine.');

  const chat = page.getByRole('complementary', { name: 'chat' });
  const box = chat.getByRole('textbox');
  await box.waitFor({ timeout: WAIT_MS });
  const column = await chat.boundingBox();
  const card = await page.locator('article.card').boundingBox();
  expect(column && card && card.x >= column.x + column.width).toBe(true);

  await box.fill('Why level 0?');
  await chat.getByRole('button', { name: 'Send' }).click();
  await chat.getByText('Heard you.').waitFor({ timeout: WAIT_MS });
  expect(claude.asked()).toContain('Why level 0?');
  expect(claude.asked()).toContain('Changes a machine.');

  await page.getByRole('button', { name: 'next' }).click();
  await showing(page, 'A guess made alone.');
  await chat.getByText('Why level 0?').waitFor({ timeout: WAIT_MS });
  await chat.getByText('Heard you.').waitFor({ timeout: WAIT_MS });

  await box.fill('And this one?');
  await chat.getByRole('button', { name: 'Send' }).click();
  await chat.getByText('And this one?').waitFor({ timeout: WAIT_MS });
  await expect.poll(() => claude.asked().split('ARGS ').length - 1, { timeout: WAIT_MS }).toBe(2);
  expect(claude.asked().split('ARGS ')[2]).toContain('--resume chat-1');
  expect(claude.asked().split('ARGS ')[2]).toContain('A guess made alone.');

  await drag(page, 10);
  await box.waitFor({ state: 'hidden', timeout: WAIT_MS });
  const pane = await page.getByRole('region', { name: 'tf', exact: true }).boundingBox();
  expect(pane && pane.x < 64).toBe(true);

  await page.reload();
  await showing(page, 'A guess made alone.');
  await page.getByRole('separator', { name: 'Resize chat' }).waitFor({ timeout: WAIT_MS });
  expect(await box.isVisible()).toBe(false);

  await drag(page, 400);
  await box.waitFor({ timeout: WAIT_MS });
  await chat.getByText('Why level 0?').waitFor({ timeout: WAIT_MS });
  await chat.getByText('And this one?').waitFor({ timeout: WAIT_MS });
}, 60_000);

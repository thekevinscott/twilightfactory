/**
 * The review page has a chat column on the left (#2100) that drags shut and open again (#2174), and keeps its messages across
 * cards and reloads. It is the Claude Code session that runs tf's mod: it shows that session's transcript, and sends
 * into it (#1628, #2172).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { chatSession, sessionEnv } from './chat-session.ts';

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
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review', ...sessionEnv() });
  const session = chatSession(cwd, env, [
    { role: 'user', text: 'Why level 0?' },
    { role: 'assistant', text: 'Heard you.' },
  ]);
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(url);
  return { page, session };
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
 * The chat shows the session's turns beside the cards. A message sent from it goes into the session as Kevin typed it,
 * and shows once the session's transcript has it. The column's shut state survives a reload, and its history,
 * which is the transcript, shows again after one (#2174).
 */
test('The review page has a chat column on the left that drags shut and open, and keeps its messages across cards and reloads', async () => {
  const { page, session } = await openSite();
  await showing(page, 'Changes a machine.');

  const chat = page.getByRole('complementary', { name: 'chat' });
  const box = chat.getByRole('textbox');
  await box.waitFor({ timeout: WAIT_MS });
  const column = await chat.boundingBox();
  const card = await page.locator('article.card').boundingBox();
  expect(column && card && card.x >= column.x + column.width).toBe(true);
  await chat.getByText('Why level 0?').waitFor({ timeout: WAIT_MS });
  await chat.getByText('Heard you.').waitFor({ timeout: WAIT_MS });

  await page.getByRole('button', { name: 'next' }).click();
  await showing(page, 'A guess made alone.');
  await chat.getByText('Why level 0?').waitFor({ timeout: WAIT_MS });

  await box.fill('And this one?');
  await chat.getByRole('button', { name: 'Send' }).click();
  await expect.poll(session.sent, { timeout: WAIT_MS }).toEqual(['And this one?']);
  session.say('user', 'And this one?');
  await chat.getByText('And this one?').waitFor({ timeout: WAIT_MS });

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

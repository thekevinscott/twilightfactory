/**
 * A new turn in the review site's chat must not pull the transcript to the bottom while Kevin reads older turns
 * (#2269). In a busy session he could not read back, since every turn the session took scrolled the chat down. The
 * chat still follows new turns while he sits at the bottom.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Locator, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { chatSession, sessionEnv } from './chat-session.ts';

const WAIT_MS = 15_000;

const FLAGS: Record<string, string> = {
  aaaa: 'target = "pr"\nlevel = 0\ncomment = "Changes a machine."\nsource = "issue #2269"\n',
};

// Enough turns to overflow the column, so the transcript scrolls.
const EARLIER = Array.from({ length: 40 }, (_, at) => ({
  role: at % 2 === 0 ? ('user' as const) : ('assistant' as const),
  text: `Earlier turn ${at}.`,
}));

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
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review', ...sessionEnv() });
  const session = chatSession(cwd, env, EARLIER);
  const url = await serve(cwd, env);
  const page: Page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  onTestFinished(() => page.close());
  await page.goto(url);
  await page.locator('article.card', { hasText: 'Changes a machine.' }).waitFor({ timeout: WAIT_MS });
  return { page, session };
};

const frames = (log: Locator) =>
  log.evaluate(
    () =>
      new Promise<void>(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );

const settledHeight = async (log: Locator, last = -1): Promise<number> => {
  await frames(log);
  const height = await log.evaluate(element => element.scrollHeight);
  return height === last ? height : settledHeight(log, height);
};

const fromBottom = (log: Locator) => log.evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight);

/**
 * Scrolled to the top, a new turn leaves `scrollTop` where Kevin put it. Scrolled back to the bottom, the next turn
 * scrolls into view.
 */
test.skip('A new chat turn keeps the scroll while Kevin reads older turns, and follows it at the bottom', async () => {
  const { page, session } = await openSite();
  const chat = page.getByRole('complementary', { name: 'chat' });
  const log = chat.locator('.chat-log');
  await chat.getByText('Earlier turn 39.').waitFor({ timeout: WAIT_MS });
  await expect.poll(() => fromBottom(log), { timeout: WAIT_MS }).toBeLessThan(2);

  // The scroll redraws the top turns at their measured heights a frame later, so read the height after that.
  await log.evaluate(async element => {
    element.scrollTop = 0;
    await new Promise(settled => {
      requestAnimationFrame(() => requestAnimationFrame(settled));
    });
  });
  // The chat draws only turns near the viewport (#2220), so the new turn shows as a taller log, not as its text.
  // Scrolled up, the chat redraws the top turns at their measured heights (#2355): wait for the first turn drawn and
  // the last one dropped, then read the height once it settles.
  await chat.getByText('Earlier turn 0.').waitFor({ timeout: WAIT_MS });
  await chat.getByText('Earlier turn 39.').waitFor({ state: 'detached', timeout: WAIT_MS });
  const before = await settledHeight(log);
  session.say('assistant', 'A turn while reading back.');
  await expect.poll(() => log.evaluate(element => element.scrollHeight), { timeout: WAIT_MS }).toBeGreaterThan(before);
  expect(await log.evaluate(element => element.scrollTop)).toBe(0);

  await log.evaluate(element => {
    element.scrollTop = element.scrollHeight;
  });
  session.say('assistant', 'A turn at the bottom.');
  await chat.getByText('A turn at the bottom.').waitFor({ timeout: WAIT_MS });
  await expect.poll(() => fromBottom(log), { timeout: WAIT_MS }).toBeLessThan(2);
}, 60_000);

/**
 * Kevin opens the review site in every way he has, and its chat takes his message each time (#2736). The mod's review
 * view sits in a narrow column, so its link wraps and a click on it opens only the first line: the plain address. The
 * key then has to come from a cookie an earlier keyed visit left. A page without one says how to get it: see
 * review-site-chat-reopened.test.ts.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, type BrowserContext, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { chatSession, sessionEnv } from './chat-session.ts';
import { freeReviewPort, serveReview } from '../../../review-server.ts';

const WAIT_MS = 15_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string, env: Record<string, string | undefined>) => serveReview(cwd, env);

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// Kills every `tf run` in `cwd`, as a loop that stops for a rebuild would.
const stopLoops = (cwd: string) => {
  for (const pid of readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) {
      continue;
    }
    try {
      const argv = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
      if (argv.at(-1) === 'run' && readlinkSync(`/proc/${pid}/cwd`) === cwd) {
        process.kill(Number(pid), 'SIGKILL');
      }
    } catch {
      // Gone already, or not ours to read.
    }
  }
};

const startSite = async () => {
  const cwd = gitRepo();
  const dir = path.join(cwd, '.tf', 'review', 'aaaa');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), 'target = "pr"\nlevel = 0\ncomment = "Changes a machine."\nsource = "issue #2736"\n');
  git(cwd, 'add', '.tf');
  git(cwd, 'commit', '-q', '-m', 'flags');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  freeReviewPort(cwd);
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review', ...sessionEnv() });
  const session = chatSession(cwd, env, [{ role: 'assistant', text: 'Ready.' }]);
  const url = await serve(cwd, env);
  return { cwd, log, session, url };
};

const newContext = async () => {
  const context = await browser.newContext();
  onTestFinished(() => context.close());
  return context;
};

const chatOf = (page: Awaited<ReturnType<BrowserContext['newPage']>>) => page.getByRole('complementary', { name: 'chat' });

const send = async (page: Awaited<ReturnType<BrowserContext['newPage']>>, message: string) => {
  const chat = chatOf(page);
  await chat.getByText('Ready.').waitFor({ timeout: WAIT_MS });
  await chat.getByRole('textbox').fill(message);
  await chat.getByRole('button', { name: 'Send' }).click();
  return chat;
};

/**
 * Kevin opens the keyed link the mod copies, sends, reloads and sends, opens the plain address his bookmark holds and
 * sends, and sends again from that page after tf's loop restarts. Every message reaches the session.
 */
test.skip('The review chat takes a message from the keyed link, a reload, a bookmark and after a loop restart', async () => {
  const { cwd, log, session, url } = await startSite();
  const context = await newContext();
  const page = await context.newPage();
  await page.goto(url);
  await send(page, 'From the link.');
  await expect.poll(session.sent, { timeout: WAIT_MS }).toEqual(['From the link.']);

  await page.reload();
  await send(page, 'After a reload.');
  await expect.poll(session.sent, { timeout: WAIT_MS }).toEqual(['From the link.', 'After a reload.']);

  const bookmark = await context.newPage();
  await bookmark.goto(`${new URL(url).origin}/system`);
  await send(bookmark, 'From my bookmark.');
  await expect.poll(session.sent, { timeout: WAIT_MS }).toEqual(['From the link.', 'After a reload.', 'From my bookmark.']);

  // The page's chat stream finds the loop gone before it starts again.
  const down = bookmark.waitForResponse(answer => new URL(answer.url()).pathname === '/api/chat/stream' && answer.status() === 503, {
    timeout: WAIT_MS,
  });
  stopLoops(realpathSync(cwd));
  await down;
  githubChanged(log);
  const chat = chatOf(bookmark);
  const answered = () => bookmark.waitForResponse(answer => new URL(answer.url()).pathname === '/api/chat', { timeout: WAIT_MS });
  await expect
    .poll(
      async () => {
        await chat.getByRole('textbox').fill('After a restart.');
        await Promise.all([answered(), chat.getByRole('button', { name: 'Send' }).click()]);
        return session.sent().includes('After a restart.');
      },
      { timeout: 30_000 },
    )
    .toBe(true);
}, 90_000);

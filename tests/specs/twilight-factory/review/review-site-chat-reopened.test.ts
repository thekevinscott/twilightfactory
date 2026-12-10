/**
 * The review chat sends from the page as Kevin opens it, not only from the keyed URL tf prints (#2223). Once that URL
 * loads, the address bar shows the plain address, and that is what a bookmark, a restored tab or a reopened browser
 * holds. A send that fails says why, not one fixed line.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, type BrowserContext, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { chatSession, sessionEnv } from './chat-session.ts';

const WAIT_MS = 15_000;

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

const startSite = async () => {
  const cwd = gitRepo();
  const dir = path.join(cwd, '.tf', 'review', 'aaaa');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), 'target = "pr"\nlevel = 0\ncomment = "Changes a machine."\nsource = "issue #2223"\n');
  git(cwd, 'add', '.tf');
  git(cwd, 'commit', '-q', '-m', 'flags');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review', ...sessionEnv() });
  const session = chatSession(cwd, env, [{ role: 'assistant', text: 'Ready.' }]);
  const url = await serve(cwd, env);
  return { session, url };
};

const newContext = async (options?: Parameters<Browser['newContext']>[0]) => {
  const context = await browser.newContext(options);
  onTestFinished(() => context.close());
  return context;
};

// Opens `address` and sends `message` from the chat, once the session's turns show.
const sendFrom = async (context: BrowserContext, address: string, message: string) => {
  const page = await context.newPage();
  await page.goto(address);
  const chat = page.getByRole('complementary', { name: 'chat' });
  await chat.getByText('Ready.').waitFor({ timeout: WAIT_MS });
  await chat.getByRole('textbox').fill(message);
  await chat.getByRole('button', { name: 'Send' }).click();
  return chat;
};

/**
 * Kevin opens tf's URL once, then comes back later from the address his browser shows: a bookmark, a restored tab, a
 * restarted browser. A restart drops cookies that last only the browser's session, so the browser here keeps only the
 * ones that outlive it. His message still reaches the session.
 */
test('A message sent from the review page reopened at its plain address after a browser restart reaches the session', async () => {
  const { session, url } = await startSite();
  const first = await newContext();
  const page = await first.newPage();
  await page.goto(url);
  await page.getByRole('complementary', { name: 'chat' }).getByText('Ready.').waitFor({ timeout: WAIT_MS });
  const shown = page.url();
  const kept = await first.storageState();
  await first.close();

  const restarted = await newContext({ storageState: { ...kept, cookies: kept.cookies.filter(cookie => cookie.expires !== -1) } });
  await sendFrom(restarted, shown, 'From my bookmark.');
  await expect.poll(session.sent, { timeout: WAIT_MS }).toEqual(['From my bookmark.']);
}, 60_000);

/**
 * A page tf's key never reached may not act (#2148), so its send fails. The chat then says what the loop answered, in
 * one line Kevin can act on from the browser's side: copy the link from tf's review view, whose wrapped link opens
 * only the plain address when clicked (#2736). It does not claim that no session runs.
 */
test('A send the loop turns down shows the loop’s reason in the chat', async () => {
  const { session, url } = await startSite();
  const plain = new URL(url).origin;
  const chat = await sendFrom(await newContext(), `${plain}/`, 'Without the key.');
  await chat.getByText("Press copy link in tf's review view in Claude Code, then open the link it copies.").waitFor({ timeout: WAIT_MS });
  expect(await chat.getByText('No Claude Code session runs tf here.').count()).toBe(0);
  expect(session.sent()).toEqual([]);
}, 60_000);

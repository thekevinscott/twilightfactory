/**
 * Kevin keeps the review site open all day and types into its chat (#2578). tf's loop restarts under it, sometimes
 * with another GitHub token than the one it had when the page opened, as when a session without GH_TOKEN starts it.
 * The page tf's printed URL opened must still act: a loop restart may not cost it its write access, or he is sent
 * back to a terminal for a new URL.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { chatSession, sessionEnv } from './chat-session.ts';

const WAIT_MS = 15_000;
const HOUR_MS = String(60 * 60 * 1000);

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

// `tf run` in `cwd` again, on the same runtime folder, so the review site's proxy reaches it at the same port.
const runLoop = (cwd: string, env: Record<string, string | undefined>) => {
  const loop = spawn(cli[0], [...cli.slice(1), 'run'], {
    cwd,
    env: { ...env, TF_WATCH_MS: HOUR_MS, TF_REFRESH_MS: HOUR_MS, TF_POLL_MS: HOUR_MS },
    stdio: 'ignore',
  });
  onTestFinished(() => {
    loop.kill('SIGKILL');
  });
};

/**
 * Kevin opens the URL tf prints and the chat shows. tf's loop then stops and starts again with another GitHub token.
 * The message he sends from the page he already has open still reaches the session.
 */
test.skip('A message sent from an open review page after tf loop restarts with another token reaches the session', async () => {
  const cwd = gitRepo();
  const dir = path.join(cwd, '.tf', 'review', 'aaaa');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), 'target = "pr"\nlevel = 0\ncomment = "Changes a machine."\nsource = "issue #2578"\n');
  git(cwd, 'add', '.tf');
  git(cwd, 'commit', '-q', '-m', 'flags');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const config = mkdtempSync(path.join(tmpdir(), 'tf-config-'));
  const { log } = await proxyRequests();
  const env = startLoop(cwd, {
    ...process.env,
    ...proxyEnv('review/review-files', log),
    GH_TOKEN: 'gho_review',
    XDG_CONFIG_HOME: config,
    ...sessionEnv(),
  });
  const session = chatSession(cwd, env, [{ role: 'assistant', text: 'Ready.' }]);
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(url);
  const chat = page.getByRole('complementary', { name: 'chat' });
  await chat.getByText('Ready.').waitFor({ timeout: WAIT_MS });

  stopLoops(realpathSync(cwd));
  runLoop(cwd, { ...env, GH_TOKEN: 'gho_rotated' });
  const active = `${new URL(url).origin}/api/active`;
  await expect.poll(async () => (await fetch(active).catch(() => undefined))?.status, { timeout: WAIT_MS }).toBe(200);
  // The session's relay reopens its request to the new loop a moment later; a turn shown in the page says it has.
  session.say('assistant', 'Back again.');
  await chat.getByText('Back again.').waitFor({ timeout: WAIT_MS });

  await chat.getByRole('textbox').fill('After the restart.');
  await chat.getByRole('button', { name: 'Send' }).click();
  await expect.poll(session.sent, { timeout: WAIT_MS }).toEqual(['After the restart.']);
}, 60_000);

/**
 * The review page's chat stream drops whenever tf's loop restarts (#2265). A browser waits 3 s by default before it
 * tries a dropped event stream again, unless the stream tells it otherwise. The page should try again within 1 s, so
 * the chat comes back fast after a restart (#2754).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { chatSession, sessionEnv } from './chat-session.ts';

const WAIT_MS = 15_000;
const RECONNECT_MS = 1000;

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

/**
 * With a chat open on a turn, tf's loop stops. The page asks for the chat stream again within 1 s of the drop, rather
 * than after the browser's default 3 s.
 */
test('The review chat tries its stream again within 1 s of a loop restart', async () => {
  const cwd = gitRepo();
  const dir = path.join(cwd, '.tf', 'review', 'aaaa');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'comment.toml'), 'target = "pr"\nlevel = 0\ncomment = "Changes a machine."\nsource = "issue #2754"\n');
  git(cwd, 'add', '.tf');
  git(cwd, 'commit', '-q', '-m', 'flags');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review', ...sessionEnv() });
  chatSession(cwd, env, [{ role: 'user', text: 'Why level 0?' }]);
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  const asked: number[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/chat/stream') {
      asked.push(Date.now());
    }
  });
  await page.goto(url);

  const chat = page.getByRole('complementary', { name: 'chat' });
  await chat.getByText('Why level 0?').waitFor({ timeout: WAIT_MS });

  const stopped = Date.now();
  stopLoops(realpathSync(cwd));
  await expect.poll(() => asked.find(at => at > stopped), { timeout: WAIT_MS }).toBeDefined();
  const again = asked.find(at => at > stopped) ?? Number.POSITIVE_INFINITY;
  expect(again - stopped).toBeLessThan(RECONNECT_MS);
}, 60_000);

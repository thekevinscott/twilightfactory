/**
 * An image dropped on the review site's chat box goes into the Claude Code session with the message, as an image
 * dropped or pasted into Claude Code's own terminal does (#2579). Kevin: "I can't drag images into chat on HTML."
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
import { chatSession, sessionEnv } from './chat-session.ts';

const WAIT_MS = 15_000;

// biome-ignore lint/security/noSecrets: a 1x1 PNG, not a secret
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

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
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'start');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review', ...sessionEnv() });
  const session = chatSession(cwd, env);
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(url);
  return { page, session };
};

/**
 * Kevin drops a PNG on the chat box, types a question and sends. The session gets his question, and the image as a
 * file it can open: the message names a path on disk that holds the bytes he dropped.
 */
test.skip('An image dropped on the chat box goes into the session with the message', async () => {
  const { page, session } = await openSite();
  const box = page.getByRole('complementary', { name: 'chat' }).getByRole('textbox');
  await box.waitFor({ timeout: WAIT_MS });

  const files = await page.evaluateHandle(base64 => {
    const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'shot.png', { type: 'image/png' }));
    return transfer;
  }, PNG.toString('base64'));
  await box.dispatchEvent('dragenter', { dataTransfer: files });
  await box.dispatchEvent('dragover', { dataTransfer: files });
  await box.dispatchEvent('drop', { dataTransfer: files });

  await box.fill('What is this?');
  await page.getByRole('button', { name: 'Send' }).click();

  await expect.poll(() => session.sent().length, { timeout: WAIT_MS }).toBe(1);
  const [sent = ''] = session.sent();
  expect(sent).toContain('What is this?');
  const image = /\/\S+\.png/.exec(sent)?.[0];
  expect(image, `no image path in ${JSON.stringify(sent)}`).toBeDefined();
  expect(readFileSync(image ?? '').equals(PNG)).toBe(true);
}, 60_000);

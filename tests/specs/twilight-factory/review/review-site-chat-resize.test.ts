/**
 * The review site's chat column has no collapse arrow (#2174). Its right border drags to resize it instead. Dragged
 * below 5% of the window it snaps shut and the right side fills the window; with the right side below 20% that side
 * snaps shut and the chat fills the window. A shut side drags back open from its edge.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;

const LONG = 'x'.repeat(600);
const FLAGS: Record<string, string> = {
  aaaa: `target = "pr"\nlevel = 0\ncomment = "A wide one.\\n\\n\`\`\`\\n${LONG}\\n\`\`\`\\n"\nsource = "issue #1934"\n`,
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
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);
  const page: Page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  onTestFinished(() => page.close());
  await page.goto(url);
  return page;
};

const WIDTH = 1280;

/** Drags the chat's border from where it is to `x`, as Kevin would with the mouse. */
const drag = async (page: Page, x: number) => {
  const handle = await page.getByRole('separator', { name: 'Resize chat' }).boundingBox();
  if (!handle) {
    throw new Error('the chat has no border to drag');
  }
  const y = handle.y + handle.height / 2;
  await page.mouse.move(handle.x + handle.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 8 });
  await page.mouse.up();
};

const width = async (page: Page, name: 'chat' | 'tf') => {
  const box = await page.getByRole(name === 'chat' ? 'complementary' : 'region', { name, exact: true }).boundingBox();
  return box ? box.width : 0;
};

/** Kevin's words: "Below say, 5% have it snap shut. Same the other way, if the right side is < 20% make it snap shut to the right." */
test('The chat has no collapse arrow; its border drags, snaps shut at the edges and drags back open', async () => {
  const page = await openSite();
  await page.locator('article.card', { hasText: 'A wide one.' }).waitFor({ timeout: WAIT_MS });
  const chat = page.getByRole('complementary', { name: 'chat' });
  const box = chat.getByRole('textbox');
  await box.waitFor({ timeout: WAIT_MS });

  expect(await chat.getByRole('button', { name: /collapse|expand/i }).count()).toBe(0);

  await drag(page, 500);
  expect(Math.abs((await width(page, 'chat')) - 500)).toBeLessThan(12);

  await drag(page, WIDTH * 0.04);
  await box.waitFor({ state: 'hidden', timeout: WAIT_MS });
  expect(await width(page, 'tf')).toBeGreaterThan(WIDTH - 12);

  await drag(page, 400);
  await box.waitFor({ timeout: WAIT_MS });
  expect(Math.abs((await width(page, 'chat')) - 400)).toBeLessThan(12);

  await drag(page, WIDTH * 0.78);
  expect(Math.abs((await width(page, 'chat')) - WIDTH * 0.78)).toBeLessThan(12);

  await drag(page, WIDTH * 0.85);
  await page.getByRole('region', { name: 'tf', exact: true }).waitFor({ state: 'hidden', timeout: WAIT_MS });
  expect(await width(page, 'chat')).toBeGreaterThan(WIDTH - 12);

  await drag(page, 700);
  await page.getByRole('region', { name: 'tf', exact: true }).waitFor({ timeout: WAIT_MS });
  expect(Math.abs((await width(page, 'chat')) - 700)).toBeLessThan(12);
}, 60_000);

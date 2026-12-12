/**
 * The chat on the review site is a docked column (#1934), on the left like Claude Code's (#2100). The page's content
 * sits beside it, so nothing, not even a wide code block, runs behind the chat or its draggable border (#2174). Only the open tab's `main` is on screen (#2182).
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
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('review/review-files', log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);
  const page: Page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  onTestFinished(() => page.close());
  await page.goto(url);
  return page;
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

const leftEdge = async (page: Page, selector: string) => {
  const box = await page.locator(selector).boundingBox();
  return box ? box.x : Number.NEGATIVE_INFINITY;
};

/** A flag with a 600-character code line is the widest content; the check holds with the chat open and dragged shut (#2174). */
test.skip('The chat docks as a column beside the page, so no content sits behind it, open or shut', async () => {
  const page = await openSite();
  await page.locator('article.card', { hasText: 'A wide one.' }).waitFor({ timeout: WAIT_MS });
  const chat = page.getByRole('complementary', { name: 'chat' });
  const border = page.getByRole('separator', { name: 'Resize chat' });

  const behind: string[] = [];
  for (const state of ['open', 'shut']) {
    if (state === 'shut') {
      await drag(page, 10);
      await chat.getByRole('textbox').waitFor({ state: 'hidden', timeout: WAIT_MS });
    }
    const edge = await border.boundingBox();
    const end = edge ? edge.x + edge.width : Number.POSITIVE_INFINITY;
    for (const selector of ['.pages', '.deck', 'main:visible', 'article.card']) {
      const left = await leftEdge(page, selector);
      if (left < end) {
        behind.push(`${state}: ${selector} starts at ${left}, the chat ends at ${end}`);
      }
    }
    if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) {
      behind.push(`${state}: the page scrolls sideways`);
    }
  }
  expect(behind).toEqual([]);
}, 60_000);

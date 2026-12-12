/**
 * The system tab has one scrollbar, the lanes' (#2881). The page under the status bar was a full window tall, so the
 * whole page scrolled by the status bar's height and showed a second, larger scrollbar beside the lanes' own.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;
const REPO = 'https://github.com/thekevinscott/twilightfactory';

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string) => {
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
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

const lane = (index: number) => ({
  branch: index === 0 ? 'train' : `train-fix-${30 + index}`,
  number: 40 + index,
  url: `${REPO}/pull/${40 + index}`,
  state: 'testing',
  riders: [{ number: 100 + index, title: `Add rider ${index}`, url: `${REPO}/pull/${100 + index}` }],
});

// Twelve lanes are more than a 700 px tall page holds, so the lanes column has to scroll.
const SYSTEM = { lanes: Array.from({ length: 12 }, (_, index) => lane(index)), apart: [], main: { label: 'passing', tone: 'ok' } };

/** Only the lanes column scrolls on the system tab; the page itself fits the window. */
describe.skip('The system tab scrolls only its lanes', () => {
  /** With more lanes than fit, the lanes column scrolls and the page does not. */
  test('The page fits a 700 px tall window while twelve lanes scroll in their column', async () => {
    const cwd = gitRepo();
    writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
    const url = await serve(cwd);
    const page = await browser.newPage({ viewport: { width: 1280, height: 700 }, reducedMotion: 'reduce' });
    onTestFinished(() => page.close());
    await page.route('**/api/system*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SYSTEM) }));
    await page.goto(new URL('/trains/', url).href);
    await page.locator('section.lane[data-branch="train"]').waitFor({ timeout: WAIT_MS });
    await page.evaluate(() => document.fonts.ready);

    const scroll = await page.evaluate(() => {
      const root = document.scrollingElement ?? document.documentElement;
      const lanes = document.querySelector('.trains');
      return {
        pageOverflow: root.scrollHeight - root.clientHeight,
        lanesScroll: lanes ? lanes.scrollHeight > lanes.clientHeight : false,
      };
    });
    expect(scroll).toEqual({ pageOverflow: 0, lanesScroll: true });
  }, 60_000);
});

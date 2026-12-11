/**
 * The system canvas reads left to right the way work flows (#2210): the queued pull requests no train has taken on
 * the left, the trains in the middle with `train` above the other trains, and `main` on the right.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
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

// The main train with one rider, one split half with its culprit, and one pull request queued.
const SYSTEM = {
  lanes: [
    {
      branch: 'train',
      number: 20,
      url: `${REPO}/pull/20`,
      state: 'testing',
      riders: [{ number: 11, title: 'Add the first rider', url: `${REPO}/pull/11` }],
    },
    {
      branch: 'split-19-a',
      number: 21,
      url: `${REPO}/pull/21`,
      state: 'failed',
      riders: [{ number: 16, title: 'Break the build', url: `${REPO}/pull/16`, culprit: true }],
    },
  ],
  apart: [{ number: 13, title: 'Come after the build', url: `${REPO}/pull/13`, reason: 'waiting for the next train' }],
};

const box = async (page: Page, selector: string) => {
  const found = await page.locator(selector).boundingBox();
  if (!found) {
    throw new Error(`${selector} has no box`);
  }
  return found;
};

/** Each part of the system sits in its own column, in the order a pull request moves through them. */
describe('The system canvas columns', () => {
  /** Queued, then the trains stacked with `train` on top, then main, left to right. */
  test('Queued, trains and main sit left to right, with the main train above the other trains', async () => {
    const cwd = gitRepo();
    writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
    const url = await serve(cwd);
    const page: Page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    onTestFinished(() => page.close());
    await page.route('**/api/system*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SYSTEM) }));
    await page.goto(new URL('/system/', url).href);
    await page.locator('section.lane[data-branch="train"]').waitFor({ timeout: WAIT_MS });

    const queued = await box(page, 'section.apart');
    const train = await box(page, 'section.lane[data-branch="train"]');
    const fix = await box(page, 'section.lane[data-branch="split-19-a"]');

    expect(queued.x + queued.width).toBeLessThanOrEqual(train.x);
    expect(await page.locator('section.main').count()).toBe(1);
    const main = await box(page, 'section.main');
    expect(fix.x).toBeCloseTo(train.x, 0);
    expect(fix.y).toBeGreaterThanOrEqual(train.y + train.height);
    expect(main.x).toBeGreaterThanOrEqual(Math.max(train.x + train.width, fix.x + fix.width));
    expect(await page.locator('section.main h2').textContent()).toBe('main');
  }, 60_000);
});

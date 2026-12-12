/**
 * On the system tab, a circle that moves flies there as a copy drawn above the layout, while the real one waits hidden
 * at its new place. The lanes scroll on their own (#2633), so a scroll during that flight left the copy heading for
 * where the lane used to be: the dots got left behind (#2807).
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

const rider = (number: number) => ({ number, title: `Add rider ${number}`, url: `${REPO}/pull/${number}` });

const lane = (index: number, extra: number[] = []) => ({
  branch: index === 0 ? 'train' : `train-fix-${30 + index}`,
  number: 40 + index,
  url: `${REPO}/pull/${40 + index}`,
  state: 'testing',
  riders: [rider(100 + index * 2), rider(101 + index * 2), ...extra.map(rider)],
});

// Twelve lanes overflow a 700 px tall page. Pull request 13 waits in Queued, then boards the first train.
const system = (boarded: boolean) => ({
  lanes: Array.from({ length: 12 }, (_, index) => lane(index, index === 0 && boarded ? [13] : [])),
  apart: boarded ? [] : [{ number: 13, title: 'Come after the build', url: `${REPO}/pull/13`, reason: 'waiting for the next train' }],
  main: { label: 'passing', tone: 'ok' },
});

const openSystem = async (answer: () => object) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1280, height: 700 }, reducedMotion: 'no-preference' });
  onTestFinished(() => page.close());
  await page.route('**/api/system*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer()) }));
  // The tab follows the loop's one stream, `/api/machines`, with no poll (#2536, #2701). Each answer ends the stream, and the
  // short retry asks again.
  await page.route('**/api/machines', route =>
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: `retry: 100\ndata: ${JSON.stringify({ machines: [], system: answer() })}\n\n`,
    }),
  );
  await page.goto(new URL('/trains/', url).href);
  await page.locator('section.lane[data-branch="train"]').waitFor({ timeout: WAIT_MS });
  await page.evaluate(() => document.fonts.ready);
  return page;
};

/** A scroll of the lanes carries a moving circle along with them. */
describe.skip('Moving circles while the lanes scroll', () => {
  /**
   * Pull request 13 boards the first train and flies there from Queued. The test holds the flight still, scrolls the
   * lanes, then plays it to its last frame: the copy must sit on the circle's real place, not where the lane was.
   */
  test('A circle that flies during a scroll lands where its lane is now', async () => {
    let boarded = false;
    const page = await openSystem(() => system(boarded));
    boarded = true;
    const flight = page.locator('.board > .flight[data-pull="13"]');
    await flight.waitFor({ state: 'attached', timeout: WAIT_MS });
    await flight.evaluate(element => {
      for (const motion of element.getAnimations()) {
        motion.pause();
      }
    });

    const trains = page.locator('.trains');
    await trains.evaluate(element => {
      element.scrollTop = 200;
    });
    await expect.poll(() => trains.evaluate(element => element.scrollTop), { timeout: WAIT_MS }).toBe(200);
    // Scroll events fire on the next frame.
    await page.evaluate(
      () =>
        new Promise(resolve => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        }),
    );

    await flight.evaluate(element => {
      for (const motion of element.getAnimations()) {
        motion.currentTime = Number(motion.effect?.getComputedTiming().endTime) - 1;
      }
    });
    const copy = await flight.boundingBox();
    const real = await page.locator('section.lane[data-branch="train"] li.cell[data-pull="13"]').boundingBox();
    expect(copy).not.toBeNull();
    expect(real).not.toBeNull();
    expect(Math.abs((copy?.y ?? 0) - (real?.y ?? 0))).toBeLessThan(2);
    expect(Math.abs((copy?.x ?? 0) - (real?.x ?? 0))).toBeLessThan(2);
  }, 60_000);
});

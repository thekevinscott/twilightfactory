/**
 * The system tab is a fixed layout, not a canvas to drag (#2633). It holds the Queued column, a train or two and main,
 * so it fits a screen, and panning only hid parts of it. Queued sits on the left and main on the right edge; when the
 * lanes outgrow the height, only they scroll.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;
// The stub stream ends each answer and the page asks again within its retry, so a change shows quickly (#2536).
const STREAM_RETRY_MS = 300;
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

const lane = (index: number, state: string) => ({
  branch: index === 0 ? 'train' : `train-fix-${30 + index}`,
  number: 40 + index,
  url: `${REPO}/pull/${40 + index}`,
  state,
  riders: [
    { number: 100 + index * 2, title: `Add rider ${index}a`, url: `${REPO}/pull/${100 + index * 2}` },
    { number: 101 + index * 2, title: `Add rider ${index}b`, url: `${REPO}/pull/${101 + index * 2}` },
  ],
});

// Twelve lanes are more than a 700 px tall page holds; one pull request waits in Queued.
const system = (state: string, count = 12) => ({
  lanes: Array.from({ length: count }, (_, index) => lane(index, state)),
  apart: [{ number: 13, title: 'Come after the build', url: `${REPO}/pull/13`, reason: 'waiting for the next train' }],
  main: { label: 'passing', tone: 'ok' },
});

// The loop is stubbed at the browser. Each answer comes from `answer`, so a test can change what the stream sends next.
// Reduced motion keeps a redraw from sliding lanes while the test measures them.
const openSystem = async (answer: () => object, width = 1280) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width, height: 700 }, reducedMotion: 'reduce' });
  onTestFinished(() => page.close());
  await page.route('**/api/system*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer()) }));
  // The page follows the loop's one stream, `/api/machines`, rather than polling (#2536, #2701); each reconnect gets what `answer` holds now.
  await page.route('**/api/machines', route =>
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: `retry: ${STREAM_RETRY_MS}\ndata: ${JSON.stringify({ machines: [], system: answer() })}\n\n`,
    }),
  );
  await page.goto(new URL('/trains/', url).href);
  await page.locator('section.lane[data-branch="train"]').waitFor({ timeout: WAIT_MS });
  // A late font shifts the columns by a few pixels, which would read as the drag moving them.
  await page.evaluate(() => document.fonts.ready);
  return page;
};

const box = async (page: Page, selector: string) => {
  const found = await page.locator(selector).boundingBox();
  if (!found) {
    throw new Error(`${selector} has no box`);
  }
  return found;
};

/** Where Queued, main and the first lane sit on the page. */
const places = async (page: Page) => ({
  queued: await box(page, 'section.apart'),
  main: await box(page, 'section.main'),
  first: await box(page, 'section.lane[data-branch="train"]'),
});

/** The tab lays its parts out to the window; the reader scrolls the lanes, and nothing else moves. */
describe('The system tab as a fixed layout', () => {
  /** A drag from empty space below Queued, the move that panned the old canvas, leaves every part where it was. */
  test('Dragging the system tab moves nothing', async () => {
    const page = await openSystem(() => system('testing', 1));
    const before = await places(page);
    const from = { x: before.queued.x + before.queued.width / 2, y: before.queued.y + before.queued.height + 60 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    // Rightward, so the pointer never lets go over the chat's resize border.
    await page.mouse.move(from.x + 150, from.y - 90, { steps: 5 });
    await page.mouse.up();
    expect(await places(page)).toEqual(before);
  }, 60_000);

  /** Main's card ends at the tab's right edge, so the goal the trains head for is always in view. */
  test("Main's card is pinned to the right edge of the tab", async () => {
    const page = await openSystem(() => system('testing', 1), 1920);
    const view = await box(page, '#trains');
    const main = await box(page, 'section.main');
    expect(view.x + view.width - (main.x + main.width)).toBeLessThanOrEqual(24);
  }, 60_000);

  /**
   * With more lanes than fit, the wheel over them scrolls only the lanes: Queued and main stay put, and an update that
   * redraws the lanes keeps them scrolled where the reader left them.
   */
  test('Scrolling the lanes leaves Queued and main where they were, across a redraw', async () => {
    let state = 'testing';
    const page = await openSystem(() => system(state));
    const before = await places(page);
    const last = await box(page, 'section.lane[data-branch="train-fix-41"]');
    expect(last.y + last.height).toBeGreaterThan(700);

    await page.mouse.move(before.first.x + before.first.width / 2, before.first.y + before.first.height / 2);
    await page.mouse.wheel(0, 400);
    await expect.poll(async () => (await box(page, 'section.lane[data-branch="train"]')).y, { timeout: WAIT_MS }).toBeLessThan(before.first.y - 100);
    const scrolled = await places(page);
    expect(scrolled.queued).toEqual(before.queued);
    expect(scrolled.main).toEqual(before.main);
    expect(scrolled.first.width).toBeCloseTo(before.first.width, 0);

    state = 'failed';
    await page.locator('section.lane[data-branch="train"][data-state="failed"]').waitFor({ timeout: WAIT_MS });
    const redrawn = await places(page);
    expect(redrawn.first.y).toBeCloseTo(scrolled.first.y, 0);
    expect(redrawn.queued).toEqual(before.queued);
    expect(redrawn.main).toEqual(before.main);
  }, 60_000);
});

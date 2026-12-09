/**
 * The review site's system view is a canvas like Figma's (#2204): drag the background to pan it, and zoom with the
 * wheel or a pinch, centred on the pointer. Lanes and cards keep their links at every zoom.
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

// One train with two riders and one pull request queued, as the loop answers /api/system.
const SYSTEM = {
  lanes: [
    {
      branch: 'train',
      number: 20,
      url: `${REPO}/pull/20`,
      state: 'testing',
      riders: [
        { number: 11, title: 'Add the first rider', url: `${REPO}/pull/11` },
        { number: 12, title: 'Add the second rider', url: `${REPO}/pull/12` },
      ],
    },
  ],
  apart: [{ number: 13, title: 'Come after the build', url: `${REPO}/pull/13`, reason: 'waiting for the next train' }],
};

// The loop is stubbed at the browser, so the page draws exactly this view.
const openSystem = async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), `[review.server]\nport = ${45_000 + Math.floor(Math.random() * 5000)}\n`);
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  onTestFinished(() => page.close());
  await page.route('**/api/system*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SYSTEM) }));
  await page.goto(new URL('/system/', url).href);
  await page.locator('section.lane[data-branch="train"]').waitFor({ timeout: WAIT_MS });
  return page;
};

const laneBox = async (page: Page) => {
  const box = await page.locator('section.lane[data-branch="train"]').boundingBox();
  if (!box) {
    throw new Error('the train lane has no box');
  }
  return box;
};

// A point on the canvas's background: inside the view, below everything it draws.
const background = async (page: Page) => {
  const view = await page.locator('#system').boundingBox();
  const apart = await page.locator('section.apart').boundingBox();
  if (!(view && apart)) {
    throw new Error('the system view has no box');
  }
  const y = apart.y + apart.height + 40;
  if (y >= view.y + view.height) {
    throw new Error(`the system view ends at ${view.y + view.height}, above its background at ${y}`);
  }
  return { x: view.x + view.width / 2, y };
};

/** Pan and zoom are the view's own: they move what it draws, never the data it reads. */
describe('The system view as a canvas', () => {
  /** Dragging empty space moves every lane with the pointer, in any direction. */
  test('Dragging the background pans the whole view', async () => {
    const page = await openSystem();
    const before = await laneBox(page);
    const from = await background(page);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x - 150, from.y - 90, { steps: 5 });
    await page.mouse.up();
    const after = await laneBox(page);
    expect(after.x - before.x).toBeCloseTo(-150, 0);
    expect(after.y - before.y).toBeCloseTo(-90, 0);
  }, 60_000);

  /** The wheel zooms around the pointer, so the spot under it stays put while the lanes grow. */
  test('The wheel zooms in centred on the pointer', async () => {
    const page = await openSystem();
    const before = await laneBox(page);
    const at = { x: before.x + before.width * 0.25, y: before.y + before.height * 0.5 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, -300);
    await expect.poll(async () => (await laneBox(page)).width, { timeout: WAIT_MS }).toBeGreaterThan(before.width * 1.2);
    const after = await laneBox(page);
    expect((at.x - after.x) / after.width).toBeCloseTo(0.25, 2);
    expect((at.y - after.y) / after.height).toBeCloseTo(0.5, 2);
  }, 60_000);

  /** A trackpad pinch reaches the page as a wheel with ctrl held; it zooms out as well as in. */
  test('A pinch zooms out centred on the pointer', async () => {
    const page = await openSystem();
    const before = await laneBox(page);
    const at = { x: before.x + before.width * 0.5, y: before.y + before.height * 0.5 };
    await page.mouse.move(at.x, at.y);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, 200);
    await page.keyboard.up('Control');
    await expect.poll(async () => (await laneBox(page)).width, { timeout: WAIT_MS }).toBeLessThan(before.width * 0.9);
    const after = await laneBox(page);
    expect((at.x - after.x) / after.width).toBeCloseTo(0.5, 2);
  }, 60_000);

  /** Panned and zoomed, each card still links to its pull request, and the next poll keeps the view where it was. */
  test('Cards keep their links, and a redraw keeps the pan and zoom', async () => {
    const page = await openSystem();
    const before = await laneBox(page);
    await page.mouse.move(before.x + 10, before.y + 10);
    await page.mouse.wheel(0, -300);
    await expect.poll(async () => (await laneBox(page)).width, { timeout: WAIT_MS }).toBeGreaterThan(before.width * 1.2);
    const zoomed = await laneBox(page);
    // A second answer means the page has drawn the first.
    await page.waitForResponse('**/api/system*', { timeout: WAIT_MS });
    await page.waitForResponse('**/api/system*', { timeout: WAIT_MS });
    const redrawn = await laneBox(page);
    expect(redrawn.width).toBeCloseTo(zoomed.width, 0);
    expect(redrawn.x).toBeCloseTo(zoomed.x, 0);
    expect(await page.locator('li.cell a').evaluateAll(links => links.map(link => link.getAttribute('href')))).toEqual([
      `${REPO}/pull/11`,
      `${REPO}/pull/12`,
      `${REPO}/pull/13`,
    ]);
  }, 60_000);
});

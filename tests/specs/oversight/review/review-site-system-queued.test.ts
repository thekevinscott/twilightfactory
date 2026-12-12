/**
 * Queued pull requests float on the system canvas as bare circles, two to a row at its left edge, left of the trains,
 * with no card, border or heading around them (#2573, #2882).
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

const SYSTEM = {
  lanes: [
    {
      branch: 'train',
      number: 20,
      url: `${REPO}/pull/20`,
      state: 'testing',
      riders: [{ number: 11, title: 'Add the first rider', url: `${REPO}/pull/11` }],
    },
  ],
  apart: [
    { number: 13, title: 'Come after the build', url: `${REPO}/pull/13`, reason: 'waiting for the next train' },
    { number: 14, title: 'Conflict with main', url: `${REPO}/pull/14`, reason: 'conflicts with main' },
    { number: 15, title: 'Miss the last build', url: `${REPO}/pull/15`, reason: 'left out of the last build' },
  ],
};

/** The queue is a loose grid of circles, two to a row, not a boxed card (#2573, #2882). */
describe.skip('The queued pull requests on the system canvas', () => {
  /**
   * Kevin: "Queued should not be a cell, issues should just float to the left in a column." (#2573) Then, on that
   * column: "These should wrap to two columns." (#2882)
   */
  test('Queued circles sit two to a row left of the trains, with no card around them', async () => {
    const cwd = gitRepo();
    writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
    const url = await serve(cwd);
    const page: Page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
    onTestFinished(() => page.close());
    await page.route('**/api/system*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SYSTEM) }));
    await page.goto(new URL('/trains/', url).href);
    await page.locator('section.lane[data-branch="train"]').waitFor({ timeout: WAIT_MS });

    const train = await page.locator('section.lane[data-branch="train"]').boundingBox();
    const circles = await page.locator('section.apart li.cell').evaluateAll(cells =>
      cells.map(each => {
        const { x, y, width, height } = each.getBoundingClientRect();
        return { x, y, width, height };
      }),
    );
    expect(train).not.toBeNull();
    expect(circles).toHaveLength(3);
    const [first, second, third] = circles.map(circle => ({ ...circle, right: circle.x + circle.width, bottom: circle.y + circle.height }));
    for (const circle of circles) {
      expect(circle.x + circle.width).toBeLessThanOrEqual(train?.x ?? 0);
    }
    expect(second?.y).toBeCloseTo(first?.y ?? Number.NaN, 0);
    expect(second?.x).toBeGreaterThanOrEqual(first?.right ?? Number.NaN);
    expect(third?.x).toBeCloseTo(first?.x ?? Number.NaN, 0);
    expect(third?.y).toBeGreaterThanOrEqual(Math.max(first?.bottom ?? Number.NaN, second?.bottom ?? Number.NaN));

    const card = await page.locator('section.apart').evaluate(each => {
      const style = getComputedStyle(each);
      return { border: style.borderTopWidth, background: style.backgroundColor };
    });
    expect(card).toEqual({ border: '0px', background: 'rgba(0, 0, 0, 0)' });
    expect(await page.locator('section.apart h2').count()).toBe(0);
  }, 60_000);
});

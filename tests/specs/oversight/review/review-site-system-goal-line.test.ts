/**
 * On the system canvas, `main` is a goal line on the right (#2628): a line as tall as the lanes beside it, right of
 * every train, so the queue and the trains read as moving toward it. The line is green while main passes and red
 * while it fails. It has only those two colours (#2630): fixing and tests due draw red too. The line is all there is
 * (#3232): no heading, no state word and no counts, so main's state reaches a screen reader only as its label.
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

const lane = (branch: string, number: number, state: string, riders: number[]) => ({
  branch,
  number,
  url: `${REPO}/pull/${number}`,
  state,
  riders: riders.map(rider => ({ number: rider, title: `Pull request ${rider}`, url: `${REPO}/pull/${rider}` })),
});

// Three trains, so the lanes stand much taller than main's label.
const system = (main: { label: string; tone: string }) => ({
  lanes: [lane('train', 20, 'testing', [11, 12]), lane('train-fix-16', 21, 'failed', [16]), lane('train-fix-17', 22, 'testing', [17])],
  apart: [{ number: 13, title: 'Come after the build', url: `${REPO}/pull/13`, reason: 'waiting for the next train' }],
  main,
});

const box = async (page: Page, selector: string) => {
  const found = await page.locator(selector).boundingBox();
  if (!found) {
    throw new Error(`${selector} has no box`);
  }
  return found;
};

const open = async (answer: ReturnType<typeof system>) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  onTestFinished(() => page.close());
  await page.route('**/api/system*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) }));
  await page.goto(new URL('/trains/', url).href);
  await page.locator('section.main').waitFor({ timeout: WAIT_MS });
  return page;
};

// The goal line is main's left edge; its colour as red, green and blue.
const lineColour = (page: Page) =>
  page.locator('section.main').evaluate(element => {
    const style = getComputedStyle(element);
    const [r = 0, g = 0, b = 0] = (style.borderLeftColor.match(/[\d.]+/g) ?? []).map(Number);
    return { width: Number.parseFloat(style.borderLeftWidth), r, g, b };
  });

/** Main is drawn as a goal line at the canvas's right edge, coloured by its state. */
describe('The main goal line', () => {
  /**
   * Main stands as tall as the lanes, from the top of the first to the bottom of the last, right of every one. It is
   * the bare line, with no text in it and no wider than the line (#3232).
   */
  test('Main is a bare line the full height of the lanes, right of every train', async () => {
    const page = await open(system({ label: 'passing', tone: 'green' }));
    const lanes = await page.locator('section.lane, section.apart').evaluateAll(found =>
      found.map(each => {
        const rect = each.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, right: rect.right };
      }),
    );
    const main = await box(page, 'section.main');
    expect(main.y).toBeLessThanOrEqual(Math.min(...lanes.map(each => each.top)));
    expect(main.y + main.height).toBeGreaterThanOrEqual(Math.max(...lanes.map(each => each.bottom)));
    expect(main.x).toBeGreaterThanOrEqual(Math.max(...lanes.map(each => each.right)));
    expect(await page.locator('section.main').textContent()).toBe('');
    expect(main.width).toBeLessThanOrEqual((await lineColour(page)).width + 2);
  }, 60_000);

  /** A passing main draws a green line, and keeps its word as its label. */
  test('The line is green while main passes', async () => {
    const page = await open(system({ label: 'passing', tone: 'green' }));
    const colour = await lineColour(page);
    expect(colour.width).toBeGreaterThanOrEqual(2);
    expect(colour.g).toBeGreaterThan(colour.r + 50);
    expect(await page.locator('section.main').getAttribute('aria-label')).toBe('main: passing');
  }, 60_000);

  /** A failing main draws a red line, and keeps its word as its label. */
  test('The line is red while main fails', async () => {
    const page = await open(system({ label: 'failing', tone: 'red' }));
    const colour = await lineColour(page);
    expect(colour.width).toBeGreaterThanOrEqual(2);
    expect(colour.r).toBeGreaterThan(colour.g + 50);
    expect(await page.locator('section.main').getAttribute('aria-label')).toBe('main: failing');
  }, 60_000);

  /**
   * The line has two colours only (#2630): a main being fixed, or with tests due, draws red like a failing one. Its
   * word stays as its label.
   */
  test.each([
    { label: 'fixing #7', tone: 'orange' },
    { label: 'tests due', tone: 'blue' },
  ])(
    'The line is red while main is $label',
    async main => {
      const failing = await lineColour(await open(system({ label: 'failing', tone: 'red' })));
      const page = await open(system(main));
      expect(await lineColour(page)).toEqual(failing);
      expect(await page.locator('section.main').getAttribute('aria-label')).toBe(`main: ${main.label}`);
    },
    60_000,
  );
});

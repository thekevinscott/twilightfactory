/**
 * On the system tab, Kevin picks queued pull requests by dragging a box around them or shift-clicking them, then drags
 * them onto the trains column. A dotted "New train" drop zone comes in to catch them while they are over the column and
 * goes away when they are dragged back out. Dropping them starts a train holding only those pull requests (#2872,
 * #2732). Driven through the review site, `tf run` and a local origin with fixture GitHub.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Locator, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';
import { bodyOf, buildBranch, contains, feeder, github, listed, pathOf, repos, runLoop, type Sent, trainRun } from '../../merging/train/train-loop.ts';

const WAIT_MS = 30_000;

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

// The head and title of each pull request tf opened.
const opened = (sent: Sent[]) =>
  sent.flatMap(request => (request.method === 'POST' && pathOf(request) === '/pulls' ? [[bodyOf(request).head, bodyOf(request).title]] : []));

const boxOf = async (locator: Locator) => {
  const box = await locator.boundingBox();
  if (!box) {
    throw new Error('expected the element on screen');
  }
  return box;
};

const centre = async (locator: Locator) => {
  const { x, y, width, height } = await boxOf(locator);
  return { x: x + width / 2, y: y + height / 2 };
};

const selected = (page: Page) =>
  page
    .locator('section.apart li.cell[aria-selected="true"]')
    .evaluateAll(cells => cells.map(cell => Number((cell as HTMLElement).dataset.pull)).toSorted((a, b) => a - b));

/** Kevin, #2872: "as I drag them to the middle pane, a 'new train' dotted border animates down to catch them." */
describe.skip('Dragging queued pull requests onto the trains on the system tab', () => {
  /**
   * #12 rides a train in flight, and #13, #14 and #15 wait behind it. A box dragged around the queue picks all three, a
   * shift-click drops #15, and dragging the rest over the trains column shows the drop zone, which goes away when they
   * come back. Dropped on it, they start `train-2` on main holding #13 and #14 only.
   */
  test('Picked pull requests dropped on the New train zone start a train holding only them', async () => {
    const { origin, author, checkout, heads } = repos([12, 13, 14, 15]);
    appendFileSync(path.join(checkout, '.twilightfactory.toml'), '\n[review.server]\nport = 0\n');
    const train = buildBranch(author, 'train', [12], heads);
    const fixture = github([...[12, 13, 14, 15].map(number => feeder(number, heads[number] ?? '')), { number: 40, ref: 'train', sha: train, autoMerge: true }]);
    fixture.runs(train, trainRun(9, train, null, 'in_progress'));
    fixture.write('pulls.json', listed({ number: 41, ref: 'train-2', sha: '' }));
    const loop = await runLoop(checkout, fixture.dir);
    const url = await serve(checkout, loop.env);
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, reducedMotion: 'reduce' });
    onTestFinished(() => page.close());
    await page.goto(url);
    await page.locator('nav.pages').getByRole('link', { name: 'trains', exact: true }).click();
    await page.locator('section.lane[data-branch="train"]').waitFor({ timeout: WAIT_MS });
    await expect.poll(() => page.locator('section.apart li.cell').count(), { timeout: WAIT_MS }).toBe(3);
    await expect.poll(() => loop.ticks(), { timeout: WAIT_MS }).toBeGreaterThanOrEqual(2);
    expect(opened(loop.sent())).toEqual([]);
    // The tab draws from its own stream, which can trail the loop's ticks: picking starts once the queue it acts on is
    // drawn, each circle pickable and showing its clock, so no later view moves them under the pointer (#3467).
    await expect.poll(() => page.locator('section.apart li.cell[data-waiting] .countdown').count(), { timeout: WAIT_MS }).toBe(3);

    const apart = await boxOf(page.locator('section.apart ul.riders'));
    await page.mouse.move(apart.x - 12, apart.y - 6);
    await page.mouse.down();
    await page.mouse.move(apart.x + apart.width + 12, apart.y + apart.height + 6, { steps: 8 });
    await page.mouse.up();
    expect(await selected(page)).toEqual([13, 14, 15]);

    await page.locator('section.apart li.cell[data-pull="15"]').click({ modifiers: ['Shift'], position: { x: 4, y: 30 } });
    expect(await selected(page)).toEqual([13, 14]);

    const zone = page.getByRole('region', { name: 'New train' });
    const from = await centre(page.locator('section.apart li.cell[data-pull="13"]'));
    const trains = await centre(page.locator('.board > .trains'));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(trains.x, trains.y, { steps: 10 });
    await expect.poll(() => zone.count(), { timeout: WAIT_MS }).toBe(1);
    await page.mouse.move(from.x, from.y, { steps: 10 });
    await expect.poll(() => zone.count(), { timeout: WAIT_MS }).toBe(0);
    await page.mouse.move(trains.x, trains.y, { steps: 10 });
    await expect.poll(() => zone.count(), { timeout: WAIT_MS }).toBe(1);
    const target = await centre(zone);
    await page.mouse.move(target.x, target.y, { steps: 4 });
    await page.mouse.up();

    await expect.poll(() => opened(loop.sent()), { timeout: WAIT_MS }).toEqual([['train-2', 'Train 2']]);
    expect([12, 13, 14, 15].map(number => contains(origin, heads[number] ?? '', 'refs/heads/train-2'))).toEqual([false, true, true, false]);
  }, 120_000);
});

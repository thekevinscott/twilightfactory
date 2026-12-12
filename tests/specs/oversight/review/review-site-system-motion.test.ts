/**
 * The system canvas moves (#2213). Each pull request is a circle with its issue's number over a PR button (#2571), queued circles
 * drift like bubbles, and each change in what the loop serves at `/api/system` plays out on screen: circles slide into
 * the train that takes them, a green train slides into main while a new one grows at the top, and a failed train slides
 * down as its circles move into its two halves.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;
// The stub stream ends each answer and the page asks again within its retry, so a change shows within a second, and its
// motion ends well inside the rest (#2536).
const WATCH_MS = 6000;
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

interface Cell {
  number: number;
  title: string;
  url: string;
  issue?: { number: number; url: string };
  reason?: string;
}

interface Lane {
  branch: string;
  number: number;
  url: string;
  state: string;
  riders: Cell[];
}

interface System {
  lanes: Lane[];
  apart: Cell[];
}

const pull = (number: number, issue?: number): Cell => ({
  number,
  title: `Pull request ${number}`,
  url: `${REPO}/pull/${number}`,
  ...(issue ? { issue: { number: issue, url: `${REPO}/issues/${issue}` } } : {}),
});

const queued = (number: number): Cell => ({ ...pull(number), reason: 'waiting for the next train' });

const lane = (branch: string, number: number, state: string, riders: Cell[]): Lane => ({ branch, number, url: `${REPO}/pull/${number}`, state, riders });

// The loop is stubbed at the browser; `answer` is what it serves now, so a test changes it to move the data on.
const openSystem = async (first: System) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  onTestFinished(() => page.close());
  const served = { answer: first };
  await page.route('**/api/system*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(served.answer) }));
  // The page follows the loop's one stream, `/api/machines`, rather than polling (#2536, #2701); each reconnect gets what the loop serves now.
  await page.route('**/api/machines', route =>
    route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: `retry: ${STREAM_RETRY_MS}\ndata: ${JSON.stringify({ machines: [], system: served.answer })}\n\n`,
    }),
  );
  await page.goto(new URL('/trains/', url).href);
  await page.locator('section.lane[data-branch="train"]').waitFor({ timeout: WAIT_MS });
  return { page, served };
};

type Box = { x: number; y: number; width: number; height: number } | null;

// Every frame for `ms`, the box of the first element each selector finds, or null while none is on the page.
const watch = (page: Page, selectors: string[], ms = WATCH_MS) =>
  page.evaluate(
    ([wanted, until]) =>
      new Promise<({ x: number; y: number; width: number; height: number } | null)[][]>(resolve => {
        const frames: ({ x: number; y: number; width: number; height: number } | null)[][] = [];
        const start = performance.now();
        const frame = () => {
          frames.push(
            wanted.map(selector => {
              const found = document.querySelector(selector);
              if (!found) {
                return null;
              }
              const { x, y, width, height } = found.getBoundingClientRect();
              return { x, y, width, height };
            }),
          );
          if (performance.now() - start < until) {
            requestAnimationFrame(frame);
          } else {
            resolve(frames);
          }
        };
        frame();
      }),
    [selectors, ms] as const,
  );

const column = (frames: Box[][], index: number) => frames.map(frame => frame[index] ?? null);

const present = (boxes: Box[]) => boxes.filter((found): found is NonNullable<Box> => found !== null);

const box = async (page: Page, selector: string, hasText?: string) => {
  const found = await page.locator(selector, hasText ? { hasText } : {}).boundingBox();
  if (!found) {
    throw new Error(`${selector} has no box`);
  }
  return found;
};

/** What the canvas draws for each pull request, and how it moves between two answers from the loop. */
describe('Motion on the system canvas', () => {
  /** A circle holds its issue's number on top and a PR button below (#2571), each a link that opens a new tab. */
  test('Each pull request is a circle with its issue number over a PR button', async () => {
    const { page } = await openSystem({ lanes: [lane('train', 20, 'testing', [pull(11, 2213)])], apart: [queued(13)] });
    const circle = await box(page, 'li.cell[data-pull="11"]');
    expect(circle.width).toBeGreaterThan(20);
    expect(circle.width).toBeCloseTo(circle.height, 0);
    const issue = page.locator('li.cell[data-pull="11"] a.issue');
    const own = page.locator('li.cell[data-pull="11"] a.pull');
    expect(await issue.count()).toBe(1);
    expect(await issue.getAttribute('href')).toBe(`${REPO}/issues/2213`);
    expect(await own.getAttribute('href')).toBe(`${REPO}/pull/11`);
    expect(await issue.getAttribute('target')).toBe('_blank');
    expect(await own.getAttribute('target')).toBe('_blank');
    expect((await issue.textContent())?.trim()).toBe('#2213');
    const top = await box(page, 'li.cell[data-pull="11"] a.issue');
    const bottom = await box(page, 'li.cell[data-pull="11"] a.pull');
    expect(top.y + top.height).toBeLessThanOrEqual(bottom.y + 1);
  }, 60_000);

  /** Queued circles drift while nothing changes; circles on a train hold still. */
  test('Queued circles float and riders stay put', async () => {
    const { page } = await openSystem({ lanes: [lane('train', 20, 'testing', [pull(11)])], apart: [queued(13)] });
    const frames = await watch(page, ['li.cell[data-pull="13"]', 'li.cell[data-pull="11"]'], 2500);
    const floating = present(column(frames, 0));
    const riding = present(column(frames, 1));
    const spread = (boxes: NonNullable<Box>[]) => Math.max(...boxes.map(({ x, y }) => Math.hypot(x - (boxes[0]?.x ?? 0), y - (boxes[0]?.y ?? 0))));
    expect(spread(floating)).toBeGreaterThan(1);
    expect(spread(riding)).toBeLessThan(0.5);
  }, 60_000);

  /** The lane says how its run stands, without the old "Train tests" label (#2574). */
  test('A train card shows how its run stands', async () => {
    const { page } = await openSystem({ lanes: [lane('train', 20, 'testing', [pull(11)])], apart: [] });
    const run = page.locator('section.lane[data-branch="train"] .run');
    expect(await run.count()).toBe(1);
    expect(((await run.textContent()) ?? '').replace(/\s+/g, ' ').trim()).toBe('testing');
  }, 60_000);

  /** When a train takes a queued pull request, its circle slides across from the queue into the train's card. */
  test('A queued circle slides into the train that takes it', async () => {
    const { page, served } = await openSystem({ lanes: [lane('train', 20, 'testing', [pull(11)])], apart: [queued(13)] });
    const frames = watch(page, ['li.cell[data-pull="13"]']);
    served.answer = { lanes: [lane('train', 20, 'testing', [pull(11), pull(13)])], apart: [] };
    const boxes = present(column(await frames, 0));
    expect(boxes.length).toBeGreaterThan(0);
    const from = boxes[0] ?? { x: 0, y: 0 };
    const to = boxes.at(-1) ?? { x: 0, y: 0 };
    const card = await box(page, 'section.lane[data-branch="train"]');
    expect(to.x).toBeGreaterThanOrEqual(card.x);
    expect(to.x - from.x).toBeGreaterThan(100);
    expect(boxes.some(({ x }) => x > from.x + 30 && x < to.x - 30)).toBe(true);
  }, 60_000);

  /** A green train's card slides right into main and goes, and the next train grows in at the top. */
  test('A passing train slides into main and a new one grows', async () => {
    const { page, served } = await openSystem({ lanes: [lane('train', 20, 'passed', [pull(11), pull(12)])], apart: [queued(13)] });
    const start = await box(page, 'section.lane[data-branch="train"]');
    const main = await box(page, 'section.main');
    const frames = watch(page, ['section.lane[data-pull="20"]', 'section.lane[data-pull="22"]']);
    served.answer = { lanes: [lane('train', 22, 'testing', [pull(13)])], apart: [] };
    const watched = await frames;
    const landed = present(column(watched, 0));
    expect(landed.some(({ x }) => x > start.x + (main.x - start.x) / 2)).toBe(true);
    expect(watched.at(-1)?.[0]).toBeNull();
    const grown = present(column(watched, 1));
    const height = grown.at(-1)?.height ?? 0;
    expect(height).toBeGreaterThan(0);
    expect(grown.some(each => each.height < height / 2)).toBe(true);
  }, 60_000);

  /** A failed train's card slides down and goes, and its circles move into the two halves it splits into. */
  test('A failing train slides down and splits into two halves', async () => {
    const { page, served } = await openSystem({ lanes: [lane('train', 20, 'failed', [pull(11), pull(12)])], apart: [] });
    const start = await box(page, 'section.lane[data-branch="train"]');
    const frames = watch(page, ['section.lane[data-pull="20"]', 'li.cell[data-pull="12"]']);
    served.answer = {
      lanes: [lane('split-20-a', 21, 'testing', [pull(11)]), lane('split-20-b', 22, 'testing', [pull(12)])],
      apart: [],
    };
    const watched = await frames;
    const sliding = present(column(watched, 0));
    expect(sliding.some(({ y }) => y > start.y + 30)).toBe(true);
    expect(watched.at(-1)?.[0]).toBeNull();
    const circle = present(column(watched, 1));
    expect(circle.length).toBeGreaterThan(0);
    const from = circle[0] ?? { x: 0, y: 0 };
    const to = circle.at(-1) ?? { x: 0, y: 0 };
    const fix = await box(page, 'section.lane[data-branch="split-20-b"]');
    expect(to.y).toBeGreaterThanOrEqual(fix.y);
    expect(circle.some(({ y }) => y > from.y + 15 && y < to.y - 15)).toBe(true);
  }, 60_000);
});

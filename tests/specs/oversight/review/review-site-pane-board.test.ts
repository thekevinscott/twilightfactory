/**
 * The review site's `mod` tab can show its open issues as a kanban board (#2689), beside the table. The board replaced the graph
 * view, so the toggles offer only the table and the board (#2880). Each
 * open issue is a card in the column for where it is on its way through tf: iceboxed, waiting, an agent working, a
 * pull request open, or riding a train. Iceboxed issues get a column of their own, since the table and the mod leave
 * them out. An epic's sub-issues sit grouped under the epic's name in whichever column each is in, since several iced
 * issues are sub-issues of an epic (#2532, #2658).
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

// #9 waits, #8 has an agent, #7's pull request is open, #6's pull request #60 rides the train, and #2 and #1 are
// iceboxed. Epic #5 waits, with sub-issue #4 at work and #3 iced under it.
const SNAPSHOT = {
  builtAt: new Date().toISOString(),
  main: { state: 'STOP' },
  issues: [
    { number: 9, title: 'Not started', state: 'open', status: 'UNCLAIMED' },
    { number: 8, title: 'Agent at it', state: 'open', status: 'WORKING' },
    { number: 7, title: 'In review', state: 'open', status: 'PR', pullRequests: [70] },
    { number: 6, title: 'On the train', state: 'open', status: 'PR', pullRequests: [60] },
    {
      number: 5,
      title: 'An epic',
      state: 'open',
      status: 'UNCLAIMED',
      progress: { done: 1, total: 3 },
      subIssues: [
        { number: 4, title: 'Sub at work', state: 'open', status: 'WORKING' },
        { number: 3, title: 'Sub iced', state: 'open', status: 'UNCLAIMED', iceboxed: true },
        { number: 10, title: 'Sub done', state: 'closed', status: 'MERGED' },
      ],
    },
  ],
  iceboxed: [
    { number: 2, title: 'Parked', state: 'open', status: 'UNCLAIMED', iceboxed: true },
    { number: 1, title: 'Parked too', state: 'open', status: 'UNCLAIMED', iceboxed: true },
  ],
};

const SYSTEM = {
  lanes: [{ branch: 'train', number: 90, url: `${REPO}/pull/90`, state: 'testing', riders: [{ number: 60, title: 'On the train', url: `${REPO}/pull/60` }] }],
  apart: [{ number: 70, title: 'In review', url: `${REPO}/pull/70`, reason: 'waiting for the next train' }],
};

// The loop is stubbed at the browser, so the page reads exactly this snapshot and these trains.
const openBoard = async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  onTestFinished(() => page.close());
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: SNAPSHOT, settings: {}, agents: [] }) }),
  );
  await page.route('**/api/system*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SYSTEM) }));
  await page.goto(new URL('mod/', url).href);
  const pane = page.locator('section.pane[aria-label="tf"] .mod-pane');
  await pane.locator('.issue-row[data-number="9"]').waitFor({ timeout: WAIT_MS });
  await pane.locator('button[data-layout="board"]').click();
  await pane.locator('.board-column[data-column="train"] .board-card[data-card="6"]').waitFor({ timeout: WAIT_MS });
  return pane;
};

/** The board is the second view of the mod tab's issues, beside the table. */
describe('The issue board in the mod tab', () => {
  /** The graph view is gone (#2880): the board covers it, so the toggles are the table and the board alone. */
  test('The layout toggles offer the table and the board, and no graph', async () => {
    const pane = await openBoard();
    expect(await pane.locator('.pane-layouts button[data-layout]').allInnerTexts()).toEqual(['table', 'board']);
    expect(await pane.locator('.pane-graph').count()).toBe(0);
  }, 60_000);

  /**
   * The columns run left to right in the order an issue moves through tf, with icebox first, and each card sits in its
   * column. #6 rides the train, so it leaves the pull request column for the train's.
   */
  test('Open and iceboxed issues sit as cards in columns by where each one is', async () => {
    const pane = await openBoard();
    expect(await pane.locator('button[data-layout="board"]').getAttribute('aria-pressed')).toBe('true');
    expect(await pane.locator('.board-column > h3').allInnerTexts()).toEqual(['Icebox', 'Waiting', 'Agent working', 'Pull request open', 'Riding a train']);
    const cards = (column: string) =>
      pane.locator(`.board-column[data-column="${column}"] .board-card`).evaluateAll(each => each.map(card => Number(card.getAttribute('data-card'))));
    expect(await cards('icebox')).toEqual([3, 2, 1]);
    expect(await cards('waiting')).toEqual([9, 5]);
    expect(await cards('working')).toEqual([8, 4]);
    expect(await cards('review')).toEqual([7]);
    expect(await cards('train')).toEqual([6]);
    const xs = await pane.locator('.board-column').evaluateAll(each => each.map(column => column.getBoundingClientRect().x));
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
  }, 60_000);

  /** A sub-issue sits under its epic's name in its column, and a closed one shows nowhere. */
  test("An epic's open sub-issues sit grouped under the epic in their columns", async () => {
    const pane = await openBoard();
    const group = (column: string) => pane.locator(`.board-column[data-column="${column}"] .board-epic[data-epic="5"]`);
    expect(await group('icebox').locator('h4').textContent()).toContain('#5 An epic');
    expect(
      await group('icebox')
        .locator('.board-card')
        .evaluateAll(each => each.map(card => card.getAttribute('data-card'))),
    ).toEqual(['3']);
    expect(
      await group('working')
        .locator('.board-card')
        .evaluateAll(each => each.map(card => card.getAttribute('data-card'))),
    ).toEqual(['4']);
    expect(await pane.locator('.board-card[data-card="10"]').count()).toBe(0);
  }, 60_000);
});

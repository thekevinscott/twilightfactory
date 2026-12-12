/**
 * The review site's `mod` tab can show its open issues as a kanban board (#2689), beside the table. The board replaced the graph
 * view, so the toggles offer only the table and the board (#2880). Each
 * open issue is a card in the column for where it is on its way through tf: iceboxed, waiting, an agent working, a
 * pull request open, or riding a train. Iceboxed issues get a column of their own, since the table and the mod leave
 * them out. Only issues that aren't epics show: an epic's open sub-issues are plain cards in their own columns, and the
 * epic itself shows nowhere on the board (#2877). A card dragged between Icebox, Queued and Agent working changes its
 * issue through tf's loop: ices it, thaws it, or starts an agent on it (#2879).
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

const serveWith = (cwd: string, env: NodeJS.ProcessEnv) => {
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

const serve = (cwd: string) => serveWith(cwd, process.env);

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
const openBoard = async (posted: string[] = []) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  onTestFinished(() => page.close());
  await page.route(/\/api\/issues\/\d+\/\w+/, route => {
    posted.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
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
    expect(await pane.locator('.board-column > h3').allInnerTexts()).toEqual(['Icebox', 'Queued', 'Agent working', 'Pull request open', 'Riding a train']);
    const cards = (column: string) =>
      pane.locator(`.board-column[data-column="${column}"] .board-card`).evaluateAll(each => each.map(card => Number(card.getAttribute('data-card'))));
    expect(await cards('icebox')).toEqual([3, 2, 1]);
    expect(await cards('queued')).toEqual([9]);
    expect(await cards('working')).toEqual([8, 4]);
    expect(await cards('review')).toEqual([7]);
    expect(await cards('train')).toEqual([6]);
    const xs = await pane.locator('.board-column').evaluateAll(each => each.map(column => column.getBoundingClientRect().x));
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
  }, 60_000);

  /**
   * The board shows only issues that aren't epics (#2877). Epic #5 is no card and no group header in any column, while
   * its open sub-issues are plain cards, and a closed one shows nowhere.
   */
  test('An epic shows nowhere on the board, and its open sub-issues are plain cards', async () => {
    const pane = await openBoard();
    expect(await pane.locator('.board-card[data-card="5"]').count()).toBe(0);
    expect(await pane.locator('.board-epic').count()).toBe(0);
    expect(await pane.locator('.board-column h4').count()).toBe(0);
    expect(await pane.locator('.board-column[data-column="icebox"] > .board-card[data-card="3"]').count()).toBe(1);
    expect(await pane.locator('.board-column[data-column="working"] > .board-card[data-card="4"]').count()).toBe(1);
    expect(await pane.locator('.board-card[data-card="10"]').count()).toBe(0);
  }, 60_000);
});

/**
 * Kevin moves an issue by dragging its card (#2879). Into Icebox labels it `icebox`, out of Icebox into Queued takes
 * the label off, and into Agent working starts an agent as `claim` does. An iced card dragged straight to Agent working
 * is thawed first, since tf never starts an agent on an iced issue. The column's name, Queued, fits both the issues
 * waiting on a blocker and those waiting for an agent.
 */
describe('Dragging cards on the issue board', () => {
  /** Each drop sends the loop the one change its column means, and a drop back into a card's own column sends none. */
  test('A card dropped in another column changes its issue through the loop', async () => {
    const posted: string[] = [];
    const pane = await openBoard(posted);
    const column = (name: string) => pane.locator(`.board-column[data-column="${name}"]`);
    await pane.locator('.board-card[data-card="9"]').dragTo(column('icebox'));
    await expect.poll(() => posted, { timeout: WAIT_MS }).toEqual(['POST /api/issues/9/icebox']);
    await pane.locator('.board-card[data-card="2"]').dragTo(column('queued'));
    await expect.poll(() => posted, { timeout: WAIT_MS }).toEqual(['POST /api/issues/9/icebox', 'POST /api/issues/2/thaw']);
    await pane.locator('.board-card[data-card="9"]').dragTo(column('working'));
    await expect.poll(() => posted.slice(2), { timeout: WAIT_MS }).toEqual(['POST /api/issues/9/start']);
    await pane.locator('.board-card[data-card="1"]').dragTo(column('working'));
    await expect.poll(() => posted.slice(3), { timeout: WAIT_MS }).toEqual(['POST /api/issues/1/thaw', 'POST /api/issues/1/start']);
    await pane.locator('.board-card[data-card="8"]').dragTo(column('working'));
    expect(posted).toHaveLength(5);
  }, 60_000);

  /** Only issues waiting, iced or at work move: a pull request or a train is past what a drag can change. */
  test('Cards with a pull request do not drag', async () => {
    const pane = await openBoard();
    expect(await pane.locator('.board-card[data-card="7"]').getAttribute('draggable')).not.toBe('true');
    expect(await pane.locator('.board-card[data-card="6"]').getAttribute('draggable')).not.toBe('true');
    expect(await pane.locator('.board-card[data-card="9"]').getAttribute('draggable')).toBe('true');
  }, 60_000);
});

/**
 * The drops reach tf's loop: POST /issues/<N>/icebox labels the issue `icebox` on GitHub, and POST /issues/<N>/thaw
 * takes the label off. Sent through the review server to a running loop, read from the requests it sends GitHub (#2879).
 */
test("POST /issues/<N>/icebox and /thaw on tf's loop label and unlabel that issue", async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('claim/issue', log), GH_TOKEN: 'gho_board_icebox' });
  const url = await serveWith(cwd, env);

  expect((await fetch(`${url}api/issues/12/icebox`, { method: 'POST' })).status).toBe(200);
  expect((await fetch(`${url}api/issues/12/thaw`, { method: 'POST' })).status).toBe(200);
  const sent = requestLog(loopLog(log))
    .filter(({ url: to }) => new URL(to).pathname.includes('/issues/12/labels'))
    .map(({ method, url: to, body }) => `${method} ${new URL(to).pathname.replace('/repos/thekevinscott/twilightfactory/', '')} ${body ?? ''}`.trim());
  expect(sent).toEqual(['POST issues/12/labels {"labels":["icebox"]}', 'DELETE issues/12/labels/icebox']);
}, 60_000);

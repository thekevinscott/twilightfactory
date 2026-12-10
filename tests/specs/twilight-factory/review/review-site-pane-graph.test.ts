/**
 * The review site's `mod` tab can show its open issues as a graph of what blocks what (#2171). Two toggle buttons at
 * the top right of the issue table switch between the table, which mimics the mod pane, and the graph. Each open issue
 * is a node drawn like its pane row, and every blocked issue gets an edge to each issue blocking it, where the table
 * nests each blocked issue under one blocker only (#2615). The graph sits on the system view's canvas (#2204): drag to
 * pan, wheel to zoom.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;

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

// #7 waits on both #3 and #5, and #9 waits on #7. #8's only blocker, #4, is closed, so it draws no edge.
const SNAPSHOT = {
  builtAt: new Date().toISOString(),
  main: { state: 'STOP' },
  issues: [
    { number: 9, title: 'Last in line', state: 'open', status: 'UNCLAIMED', blocked: true, blockedBy: [7] },
    { number: 8, title: 'Was waiting', state: 'open', status: 'UNCLAIMED', blockedBy: [4] },
    { number: 7, title: 'Needs both', state: 'open', status: 'UNCLAIMED', blocked: true, blockedBy: [3, 5] },
    { number: 5, title: 'Second blocker', state: 'open', status: 'WORKING' },
    { number: 4, title: 'Done already', state: 'closed', status: 'MERGED' },
    { number: 3, title: 'First blocker', state: 'open', status: 'PR', pullRequests: [30] },
  ],
};

const detail = (number: number) => ({
  number,
  title: SNAPSHOT.issues.find(issue => issue.number === number)?.title,
  url: `https://github.com/thekevinscott/twilightfactory/issues/${number}`,
  state: 'open',
  author: 'thekevinscott',
  labels: [],
  body: `Body of **${number}**.`,
  comments: [],
});

// The loop is stubbed at the browser, so the page reads exactly this snapshot.
const openSite = async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  onTestFinished(() => page.close());
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: SNAPSHOT, settings: {}, agents: [] }) }),
  );
  await page.route('**/api/issue?*', route => {
    const number = Number(new URL(route.request().url()).searchParams.get('number'));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(detail(number)) });
  });
  await page.goto(new URL('mod/', url).href);
  await page.locator('.mod-pane .issue-row[data-number="7"]').waitFor({ timeout: WAIT_MS });
  return page;
};

const pane = (page: Page) => page.locator('section.pane[aria-label="tf"] .mod-pane');

const layout = (name: string) => `button[data-layout="${name}"]`;

const boxOf = async (page: Page, selector: string) => {
  const box = await pane(page).locator(selector).boundingBox();
  if (!box) {
    throw new Error(`${selector} has no box`);
  }
  return box;
};

const openGraph = async () => {
  const page = await openSite();
  await pane(page).locator(layout('graph')).click();
  await pane(page).locator('.node[data-node="7"]').waitFor({ timeout: WAIT_MS });
  return page;
};

/** The table and the graph are two views of the same snapshot, switched from the table's top right corner. */
describe('The issue graph in the mod tab', () => {
  /** The table shows first; its two toggles sit above it on the right, and the pressed one names the view shown. */
  test('Two toggles at the top right of the issue table switch it to the graph and back', async () => {
    const page = await openSite();
    const table = pane(page).locator(layout('table'));
    const graph = pane(page).locator(layout('graph'));
    expect(await table.getAttribute('aria-pressed')).toBe('true');
    expect(await graph.getAttribute('aria-pressed')).toBe('false');
    const header = await boxOf(page, '.list-header');
    const toggle = await boxOf(page, layout('graph'));
    const firstRow = await boxOf(page, '.issue-row >> nth=0');
    expect(toggle.x).toBeGreaterThan(header.x + header.width / 2);
    expect(toggle.y).toBeLessThan(firstRow.y);

    await graph.click();
    await pane(page).locator('.node[data-node="7"]').waitFor({ timeout: WAIT_MS });
    expect(await graph.getAttribute('aria-pressed')).toBe('true');
    expect(await pane(page).locator('.issue-row').count()).toBe(0);

    await table.click();
    await pane(page).locator('.issue-row[data-number="7"]').waitFor({ timeout: WAIT_MS });
    expect(await pane(page).locator('.node:visible').count()).toBe(0);
  }, 60_000);

  /**
   * Each open issue is one node with its pane row's emoji, dot, title and PR, and each blocked issue draws an edge to
   * each open blocker: #7 draws one to both #3 and #5 (#2615). Cards sit in columns by status (#2597), so a blocker may
   * sit in any column: #7 and #9, both waiting, share one.
   */
  test('Every open issue is a node, and every blocked issue draws an edge to each open blocker', async () => {
    const page = await openGraph();
    const nodes = await pane(page)
      .locator('.node')
      .evaluateAll(each => each.map(node => Number(node.getAttribute('data-node'))));
    expect(nodes.sort((a, b) => a - b)).toEqual([3, 5, 7, 8, 9]);
    const edges = await pane(page)
      .locator('[data-edge]')
      .evaluateAll(each => each.map(edge => edge.getAttribute('data-edge')));
    expect(edges.sort()).toEqual(['7-3', '7-5', '9-7']);

    const first = pane(page).locator('.node[data-node="3"]');
    expect(await first.locator('.title').textContent()).toBe('#3 First blocker');
    expect(await first.locator('.emoji').textContent()).toBe('🏷️');
    expect(await first.locator('.dot').textContent()).toBe('●');
    expect(await first.locator('.pr').textContent()).toBe('#30');
    expect(await pane(page).locator('.node[data-node="9"] .emoji').textContent()).toBe('🚧');

    const working = await boxOf(page, '.node[data-node="5"]');
    const blocked = await boxOf(page, '.node[data-node="7"]');
    const last = await boxOf(page, '.node[data-node="9"]');
    expect(blocked.x).toBe(last.x);
    expect(blocked.x + blocked.width).toBeLessThan(working.x);
  }, 60_000);

  /**
   * The line between a blocked issue and its blocker reads from the blocked issue to its blocker: when the blocker sits
   * in a later column, it leaves waiting #7's right edge and ends at working #5's left edge (#2615).
   */
  test('An edge runs from the right edge of the blocked node to the left edge of its blocker', async () => {
    const page = await openGraph();
    const graph = await boxOf(page, '.pane-graph svg.edges');
    const blocked = await boxOf(page, '.node[data-node="7"]');
    const blocker = await boxOf(page, '.node[data-node="5"]');
    expect(await pane(page).locator('[data-edge="7-5"]').count()).toBe(1);
    const d = await pane(page).locator('[data-edge="7-5"]').getAttribute('d');
    const [sx, sy, ex, ey] =
      (d ?? '')
        .match(/-?[\d.]+/g)
        ?.map(Number)
        .filter((_, i, all) => i < 2 || i >= all.length - 2) ?? [];
    const scale = graph.width / Number(await pane(page).locator('.pane-graph svg.edges').getAttribute('width'));
    expect(graph.x + (sx ?? 0) * scale).toBeCloseTo(blocked.x + blocked.width, 0);
    expect(graph.y + (sy ?? 0) * scale).toBeCloseTo(blocked.y + blocked.height / 2, 0);
    expect(graph.x + (ex ?? 0) * scale).toBeCloseTo(blocker.x, 0);
    expect(graph.y + (ey ?? 0) * scale).toBeCloseTo(blocker.y + blocker.height / 2, 0);
  }, 60_000);

  /** A click on a node opens that issue's view in the pane, as Enter on its row does; back returns to the graph. */
  test('Clicking a node opens its issue in the pane, and back returns to the graph', async () => {
    const page = await openGraph();
    await pane(page).locator('.node[data-node="7"]').click();
    const heading = pane(page).locator('.issue-view h2');
    await heading.waitFor({ timeout: WAIT_MS });
    expect(await heading.textContent()).toBe('#7 Needs both');
    expect(await pane(page).locator('.node:visible').count()).toBe(0);

    await pane(page).locator('.issue-view [data-back]').click();
    await pane(page).locator('.node[data-node="7"]').waitFor({ timeout: WAIT_MS });
    expect(await pane(page).locator('.issue-view').count()).toBe(0);
  }, 60_000);

  /**
   * With the graph showing, the arrows ring graph nodes rather than the hidden table's rows, and Enter opens the ringed
   * node's issue (#2428). The first arrow rings the top node of the first column; Up and Down move within a column, and
   * Left and Right move to the nearest node in the next column that has one. #9, #8 and #7 wait, #5 works and #3 is in
   * review (#2597).
   */
  test('The arrows move the ring over the graph and Enter opens the ringed node', async () => {
    const page = await openGraph();
    const ringedNode = () =>
      pane(page)
        .locator('.node.ringed')
        .evaluateAll(each => each.map(node => Number(node.getAttribute('data-node'))));
    await page.keyboard.press('ArrowDown');
    expect(await ringedNode()).toEqual([9]);
    await page.keyboard.press('ArrowDown');
    expect(await ringedNode()).toEqual([8]);
    await page.keyboard.press('ArrowDown');
    expect(await ringedNode()).toEqual([7]);
    await page.keyboard.press('ArrowRight');
    expect(await ringedNode()).toEqual([5]);
    await page.keyboard.press('ArrowRight');
    expect(await ringedNode()).toEqual([3]);
    await page.keyboard.press('ArrowLeft');
    expect(await ringedNode()).toEqual([5]);
    expect(await pane(page).locator('.issue-row').count()).toBe(0);

    await page.keyboard.press('Enter');
    const heading = pane(page).locator('.issue-view h2');
    await heading.waitFor({ timeout: WAIT_MS });
    expect(await heading.textContent()).toBe('#5 Second blocker');
  }, 60_000);

  /** The graph pans and zooms as the system canvas does, and a poll's redraw keeps where it was left. */
  test('The graph pans by dragging its background and zooms with the wheel', async () => {
    const page = await openGraph();
    const view = await boxOf(page, '.pane-graph');
    const before = await boxOf(page, '.node[data-node="7"]');
    const from = { x: view.x + view.width - 200, y: view.y + view.height - 200 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 120, from.y + 60, { steps: 5 });
    await page.mouse.up();
    const panned = await boxOf(page, '.node[data-node="7"]');
    expect(panned.x - before.x).toBeCloseTo(120, 0);
    expect(panned.y - before.y).toBeCloseTo(60, 0);

    const at = { x: panned.x + panned.width * 0.25, y: panned.y + panned.height * 0.5 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, -300);
    await expect.poll(async () => (await boxOf(page, '.node[data-node="7"]')).width, { timeout: WAIT_MS }).toBeGreaterThan(panned.width * 1.2);
    const zoomed = await boxOf(page, '.node[data-node="7"]');
    expect((at.x - zoomed.x) / zoomed.width).toBeCloseTo(0.25, 2);

    await page.waitForResponse('**/api/pane*', { timeout: WAIT_MS });
    await page.waitForResponse('**/api/pane*', { timeout: WAIT_MS });
    const redrawn = await boxOf(page, '.node[data-node="7"]');
    expect(redrawn.x).toBeCloseTo(zoomed.x, 0);
    expect(redrawn.width).toBeCloseTo(zoomed.width, 0);
  }, 60_000);
});

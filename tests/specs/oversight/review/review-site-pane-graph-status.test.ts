/**
 * The mod tab's issue graph groups the open issues into columns by where each one is, left to right as work moves
 * (#2597). Kevin found the graph of what blocks what drew one long column with no edges, the same as the table. Each
 * column has a heading, each issue's card sits under the heading of its status, and blocked-by edges still draw.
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

type Fixture = Record<string, unknown> & { number: number };

// One open issue in each status the pane knows, and #2 blocked by #1.
const ISSUES: Fixture[] = [
  { number: 1, title: 'Not picked up', state: 'open', status: 'UNCLAIMED' },
  { number: 2, title: 'Blocked', state: 'open', status: 'UNCLAIMED', blocked: true, blockedBy: [1] },
  { number: 3, title: 'Agent at work', state: 'open', status: 'WORKING' },
  { number: 4, title: 'Opening its pull request', state: 'open', status: 'DELIVERING' },
  { number: 5, title: 'Pull request open', state: 'open', status: 'PR', pullRequests: [50] },
  { number: 6, title: 'Pull request stuck', state: 'open', status: 'STUCK', pullRequests: [60] },
  { number: 7, title: 'Pull request conflicts', state: 'open', status: 'CONFLICTED', pullRequests: [70] },
  { number: 8, title: 'Agent fixing its pull request', state: 'open', status: 'WORKING', pullRequests: [80] },
  { number: 10, title: 'Asked Kevin', state: 'open', status: 'NEEDS_KEVIN' },
  { number: 11, title: 'Done', state: 'closed', status: 'MERGED' },
];

const COLUMNS: Record<number, string> = {
  1: 'waiting',
  2: 'waiting',
  10: 'waiting',
  3: 'working',
  4: 'working',
  7: 'fixing',
  8: 'fixing',
  5: 'review',
  6: 'review',
};

// The loop is stubbed at the browser, so the page reads whatever `issues` holds at each poll.
const openGraph = async (issues: { current: Fixture[] }) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  onTestFinished(() => page.close());
  await page.route('**/api/pane*', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ state: { builtAt: new Date().toISOString(), main: { state: 'STOP' }, issues: issues.current }, settings: {}, agents: [] }),
    }),
  );
  await page.goto(new URL('mod/', url).href);
  await pane(page).locator('.issue-row[data-number="1"]').waitFor({ timeout: WAIT_MS });
  await pane(page).locator(toggle('graph')).click();
  await pane(page).locator('.node[data-node="1"]').waitFor({ timeout: WAIT_MS });
  return page;
};

const toggle = (name: string) => `button[data-layout="${name}"]`;

const pane = (page: Page) => page.locator('section.pane[aria-label="tf"] .mod-pane');

const boxOf = async (page: Page, selector: string) => {
  const box = await pane(page).locator(selector).boundingBox();
  if (!box) {
    throw new Error(`${selector} has no box`);
  }
  return box;
};

// The heading whose span holds the card's left edge.
const columnOf = async (page: Page, number: number) => {
  const card = await boxOf(page, `.node[data-node="${number}"]`);
  for (const name of ['waiting', 'working', 'fixing', 'review']) {
    const head = await boxOf(page, `.column-head[data-column="${name}"]`);
    if (Math.abs(card.x - head.x) < 2) {
      return name;
    }
  }
  return 'none';
};

/** Each card sits in the column of its issue's status, and moves when that status changes. */
describe('The issue graph groups issues by status', () => {
  /**
   * Four headed columns run left to right: waiting, working, fixing and review. An issue with no agent, blocked or
   * asking Kevin waits; one with an agent and no pull request works; a pull request that conflicts or has an agent on it
   * is fixing; any other open pull request is in review. The blocked-by edge from #2 to its blocker #1 still draws (#2615).
   */
  test('Each card sits under the heading of its status column', async () => {
    const page = await openGraph({ current: ISSUES });
    const heads = await pane(page)
      .locator('.column-head')
      .evaluateAll(each => each.map(head => [head.getAttribute('data-column'), head.textContent]));
    expect(heads).toEqual([
      ['waiting', 'Waiting'],
      ['working', 'Working'],
      ['fixing', 'Fixing'],
      ['review', 'Review'],
    ]);
    const xs = await Promise.all(heads.map(([name]) => boxOf(page, `.column-head[data-column="${name}"]`).then(box => box.x)));
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);

    const placed = Object.fromEntries(await Promise.all(Object.keys(COLUMNS).map(async key => [key, await columnOf(page, Number(key))])));
    expect(placed).toEqual(COLUMNS);
    expect(await pane(page).locator('.node[data-node="11"]').count()).toBe(0);

    const edges = await pane(page)
      .locator('[data-edge]')
      .evaluateAll(each => each.map(edge => edge.getAttribute('data-edge')));
    expect(edges).toEqual(['2-1']);
  }, 60_000);

  /** When #3's agent finishes and its pull request opens, the next poll moves its card from working to review. */
  test('An issue that moves from working to review changes column on the next refresh', async () => {
    const issues = { current: ISSUES };
    const page = await openGraph(issues);
    expect(await columnOf(page, 3)).toBe('working');

    issues.current = [...ISSUES.filter(issue => issue.number !== 3), { number: 3, title: 'Agent at work', state: 'open', status: 'PR', pullRequests: [30] }];
    await expect.poll(() => columnOf(page, 3), { timeout: WAIT_MS }).toBe('review');
  }, 60_000);
});

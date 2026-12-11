/**
 * The review site's scheduled-agents list, opened from the robot button at the top right, floats over the page as a
 * dropdown instead of opening inline above the mod tab's content (#2621). Opening it used to push the layout toggles
 * and the board down by the list's height. A click outside it or Escape closes it.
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

const SNAPSHOT = {
  builtAt: new Date().toISOString(),
  main: { state: 'STOP' },
  issues: [
    { number: 7, title: 'Needs one', state: 'open', status: 'UNCLAIMED', blocked: true, blockedBy: [3] },
    { number: 3, title: 'The blocker', state: 'open', status: 'PR', pullRequests: [30] },
  ],
};

const AGENTS = ['qa', 'refactor', 'review', 'tests-coverage', 'tests-flaky', 'tests-speed'].map(name => ({
  name,
  next: '2027-01-01T03:00:00.000Z',
  active: true,
}));

// The loop is stubbed at the browser, so the page reads exactly this snapshot, these agents and no trains.
const openBoard = async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  onTestFinished(() => page.close());
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: SNAPSHOT, settings: {}, agents: [] }) }),
  );
  await page.route('**/api/agents', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ agents: AGENTS }) }));
  await page.route('**/api/system*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ lanes: [], apart: [] }) }));
  await page.goto(new URL('mod/', url).href);
  await pane(page).locator('.issue-row[data-number="7"]').waitFor({ timeout: WAIT_MS });
  await pane(page).locator(layout('board')).click();
  await pane(page).locator('.board-card[data-card="7"]').waitFor({ timeout: WAIT_MS });
  return page;
};

const layout = (name: string) => `button[data-layout="${name}"]`;

const pane = (page: Page) => page.locator('section.pane[aria-label="tf"] .mod-pane');

const robot = (page: Page) => page.locator('header.status-bar .status-row').getByRole('button', { name: 'scheduled agents' });

// The dropdown hangs from the header, above the tabs (#2735).
const dropdown = (page: Page) => page.locator('header.status-bar .pane-popover');

const boxOf = async (page: Page, selector: string) => {
  const box = await page.locator(selector).boundingBox();
  if (!box) {
    throw new Error(`${selector} has no box`);
  }
  return box;
};

const openAgents = async (page: Page) => {
  await robot(page).click();
  await dropdown(page).locator('.scheduled-agent', { hasText: 'tests-speed' }).waitFor({ timeout: WAIT_MS });
};

/** The agents list is a dropdown over the mod tab, so opening it moves nothing under it. */
describe('The scheduled agents dropdown', () => {
  /** The board's top edge stays put with the list open, and the list's box overlaps the content rather than sitting above it. */
  test('Opening the agents list leaves the board where it was and floats over it', async () => {
    const page = await openBoard();
    const closed = await boxOf(page, '.mod-pane .pane-board');
    await openAgents(page);
    const opened = await boxOf(page, '.mod-pane .pane-board');
    expect(opened.y).toBe(closed.y);
    const list = await boxOf(page, 'header.status-bar .pane-popover');
    expect(list.y + list.height).toBeGreaterThan(opened.y);
    expect(list.x + list.width).toBeGreaterThan(opened.x + opened.width / 2);
  }, 60_000);

  /** Escape closes the list, and so does a click anywhere outside it. */
  test('Escape or a click outside closes the agents list', async () => {
    const page = await openBoard();
    await openAgents(page);
    await page.keyboard.press('Escape');
    await dropdown(page).waitFor({ state: 'hidden', timeout: WAIT_MS });
    expect(await robot(page).getAttribute('aria-expanded')).toBe('false');

    await openAgents(page);
    await page.mouse.click(20, 900);
    await dropdown(page).waitFor({ state: 'hidden', timeout: WAIT_MS });
    expect(await robot(page).getAttribute('aria-expanded')).toBe('false');
  }, 60_000);
});

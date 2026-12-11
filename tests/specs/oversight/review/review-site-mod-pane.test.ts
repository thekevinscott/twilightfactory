/**
 * The review site draws tf's mod pane in its right column (#2103), part of the epic that makes the site a browser copy
 * of Claude Code with the pane. The status row and the issue list read tf's snapshot and show what the terminal pane
 * shows: the same columns, labels, order, colours and epic expansion. The pane sits beside the chat, not inside it,
 * and the chat keeps its own width (#2122). It reads the loop's /pane, the mod's own snapshot in one read, and shows an
 * agent at work and a row that just closed as the mod does (#2123), from the session's live agents the loop serves
 * with it (#2144). The status row sits across the top of the page, above the chat and the pane (#2181). The pane
 * opens on its `mod` tab, at `/mod/` (#2182).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

// A closed row holds and fades for a second and a half, not the 6.5 s a person sees, as the mod's fade specs set it (#3051).
const FADE_ENV = { TF_FADE_HOLD_MS: '1000', TF_FADE_MS: '500' };

const serve = (cwd: string) => {
  const child: ChildProcess = spawn(cli[0], [...cli.slice(1), 'review-server'], {
    cwd,
    env: { ...process.env, ...FADE_ENV },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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

// A snapshot as tf's loop answers /state: main being fixed, a release due, and issues in every shape the list draws.
const SNAPSHOT = {
  builtAt: new Date().toISOString(),
  main: { state: 'STOP', fixing: [7], label: 'fixing #7', tone: 'orange' },
  release: { due: true },
  issues: [
    { number: 5, title: 'Agent at it', state: 'open', status: 'WORKING' },
    { number: 6, title: 'Nobody yet', state: 'open', status: 'UNCLAIMED' },
    { number: 8, title: 'Tests failed', state: 'open', status: 'TESTS_FAILED', pullRequests: [13], note: 'tf: tests failed' },
    {
      number: 9,
      title: 'An epic',
      state: 'open',
      status: 'WORKING',
      progress: { done: 1, total: 3 },
      subIssues: [
        { number: 10, title: 'In review', state: 'open', status: 'PR', pullRequests: [12] },
        { number: 11, title: 'Done already', state: 'closed', status: 'MERGED' },
        { number: 14, title: 'Stuck one', state: 'open', status: 'STUCK', pullRequests: [15] },
      ],
    },
  ],
};

// The session's live agents the loop serves beside the state: #5's issue agent, in its worktree.
const LIVE = [{ description: 'issue #5', cwd: '/repo/.worktrees/issue-5' }];

// Every issue number the page ever drew as a fading row, from before the first poll draws anything.
const watchFading = (page: Page) =>
  page.addInitScript(() => {
    const seen = new Set<string>();
    (globalThis as unknown as { fadingSeen: Set<string> }).fadingSeen = seen;
    new MutationObserver(() => {
      for (const row of document.querySelectorAll<HTMLElement>('.mod-pane .issue-row.fading')) {
        seen.add(row.dataset.number ?? '');
      }
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });

const fadingSeen = (page: Page) => page.evaluate(() => [...(globalThis as unknown as { fadingSeen: Set<string> }).fadingSeen]);

// The loop is stubbed at the browser, so the page reads exactly these snapshots: each read of /pane answers the next
// one, and the last one from then on.
const openSite = async (states: object[] = [SNAPSHOT], live: object[] = LIVE, issue: object = { number: 6, state: 'closed', stateReason: 'not_planned' }) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  let reads = 0;
  await page.route('**/api/pane*', route => {
    const state = states[Math.min(reads, states.length - 1)];
    reads += 1;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state, settings: {}, agents: [], live }) });
  });
  await page.route('**/api/issue*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(issue) }));
  await watchFading(page);
  await page.goto(new URL('mod/', url).href);
  return page;
};

const rowNumbers = (page: Page) => page.locator('.mod-pane .issue-row').evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.number));

/**
 * The status row shows main's icon and dot, then release, the robot and settings. It has no review button: review is
 * the right pane's `review` tab (#2186). Main's status word shows only in an HTML tooltip when you hover the dot, not
 * as text in the row and not as a `title` attribute (#2185).
 */
test('The review site draws the mod pane status row in its top row', async () => {
  const page = await openSite();
  const status = page.locator('header.status-bar .status-row');
  await status.waitFor({ timeout: WAIT_MS });
  expect(await status.locator('.emoji').textContent()).toBe('🟠');
  expect(await status.locator('.dot').textContent()).toBe('◯');
  expect(await status.locator('.dot').getAttribute('class')).toContain('tone-error');
  expect(await status.locator('button').allInnerTexts()).toEqual(['release due', '🤖', '⚙']);
  expect(await status.locator('[title]').count()).toBe(0);
  expect(await status.locator('.state').count()).toBe(0);
  const tooltip = status.locator('[role="tooltip"]');
  expect(await tooltip.textContent()).toBe('fixing #7');
  expect(await tooltip.isVisible()).toBe(false);
  await status.locator('.dot').hover();
  await tooltip.waitFor({ state: 'visible', timeout: WAIT_MS });
  expect(await status.locator('button', { hasText: 'release due' }).locator('span').getAttribute('class')).toContain('tone-warning');
}, 60_000);

/**
 * The list sorts newest first under an Issue and PR header, with each row's emoji, dot colour, title, note and pull
 * request. An epic opens to its open sub-issues and a toggle for its closed ones.
 */
test('The review site draws the mod pane issue list with its epics', async () => {
  const page = await openSite();
  await page.locator('.mod-pane .issue-row[data-number="9"]').waitFor({ timeout: WAIT_MS });
  expect(await page.locator('.mod-pane .list-header span').allInnerTexts()).toEqual(['Issue', 'PR']);
  expect(await rowNumbers(page)).toEqual(['9', '8', '6', '5']);

  const row = (number: number) => page.locator(`.mod-pane .issue-row[data-number="${number}"]`);
  expect(await row(9).locator('.disclosure').textContent()).toBe('▸');
  expect(await row(9).locator('.title').textContent()).toBe('#9 An epic (1/3)');
  expect(await row(8).locator('.emoji').textContent()).toBe('❌');
  expect(await row(8).locator('.dot').getAttribute('class')).toContain('tone-error');
  expect(await row(8).locator('.note').textContent()).toBe('  tf: tests failed');
  expect(await row(8).locator('.pr').textContent()).toBe('#13');
  expect(await row(6).locator('.emoji').textContent()).toBe('');
  expect(await row(6).locator('.dot').textContent()).toBe('◯');
  expect(await row(6).locator('.dot').getAttribute('class')).toContain('dim');
  expect(await row(5).locator('.emoji').textContent()).toBe('🤖');

  await row(9).locator('.disclosure').click();
  expect(await row(9).locator('.disclosure').textContent()).toBe('▾');
  expect(await rowNumbers(page)).toEqual(['9', '10', '14', '8', '6', '5']);
  const toggle = page.locator('.mod-pane .closed-toggle');
  expect(await toggle.textContent()).toBe('show 1 closed');
  expect(await row(10).locator('.emoji').textContent()).toBe('🏷️');
  expect(await row(10).locator('.dot').getAttribute('class')).toContain('dim');
  expect(await row(10).locator('.pr').textContent()).toBe('#12');
  expect(await row(14).locator('.pr').textContent()).toBe('#15 stuck');
  expect(await row(10).getAttribute('class')).toContain('sub');

  await toggle.click();
  expect(await page.locator('.mod-pane .closed-toggle').textContent()).toBe('hide 1 closed');
  expect(await rowNumbers(page)).toEqual(['9', '10', '11', '14', '8', '6', '5']);
  expect(await row(11).locator('.emoji').textContent()).toBe('✅');
  expect(await row(11).getAttribute('class')).toContain('dim');
}, 60_000);

const SPIN = ['◐', '◓', '◑', '◒'];

/**
 * A row whose agent is at work shows the robot and a dot that spins in the suggestion colour, as the mod's row does
 * for a live agent (#2123). The loop marks that row as working only while its agent's process lives.
 */
test('The review site shows an agent at work on its row with the robot and a spinning dot', async () => {
  const page = await openSite();
  const row = page.locator('.mod-pane .issue-row[data-number="5"]');
  await row.waitFor({ timeout: WAIT_MS });
  expect(await row.locator('.emoji').textContent()).toBe('🤖');
  const dot = row.locator('.dot');
  expect(await dot.getAttribute('class')).toContain('tone-suggestion');
  const first = (await dot.textContent()) ?? '';
  expect(SPIN).toContain(first);
  await expect.poll(() => dot.textContent(), { timeout: WAIT_MS }).not.toBe(first);
  expect(SPIN).toContain(await dot.textContent());
  expect(await page.locator('.mod-pane .issue-row[data-number="6"] .dot').textContent()).toBe('◯');
}, 60_000);

/**
 * The rows follow the session's live agents, not the loop's working mark, as the mod's rows do (#2144). A row tf marks
 * working with no live agent of the session shows tf's yellow dot and a still dot. A pull request's agent in an issue's
 * worktree spins that row's dot and keeps its emoji, and an issue agent shows the robot even where tf asks Kevin.
 */
test('The review site marks each row from the live agents, as the mod does', async () => {
  const asking = { ...SNAPSHOT, issues: [...SNAPSHOT.issues, { number: 16, title: 'Asks Kevin', state: 'open', status: 'NEEDS_KEVIN' }] };
  const live = [
    { description: 'pr issue-8', cwd: '/repo/.worktrees/issue-8' },
    { description: 'issue #16', cwd: '/repo/.worktrees/issue-16' },
  ];
  const page = await openSite([asking], live);
  const row = (number: number) => page.locator(`.mod-pane .issue-row[data-number="${number}"]`);
  await row(16).waitFor({ timeout: WAIT_MS });
  expect(await row(5).locator('.emoji').textContent()).toBe('🟡');
  expect(await row(5).locator('.dot').textContent()).toBe('●');
  expect(await row(5).locator('.dot').getAttribute('data-spin')).toBeNull();
  expect(await row(8).locator('.emoji').textContent()).toBe('❌');
  expect(SPIN).toContain(await row(8).locator('.dot').textContent());
  expect(await row(8).locator('.dot').getAttribute('class')).toContain('tone-suggestion');
  expect(await row(16).locator('.emoji').textContent()).toBe('🤖');
  expect(SPIN).toContain(await row(16).locator('.dot').textContent());
}, 60_000);

/**
 * An issue that leaves the open list stays a moment as a closed row, 🚫 when closed without a fix, then goes, as the
 * mod's pane fades it out (#2123). The site holds and fades it for as long as the server's TF_FADE_HOLD_MS and
 * TF_FADE_MS say, as the mod does, so it goes well before the default 6.5 s (#3051).
 */
test('The review site keeps a row that just closed, then drops it', async () => {
  const gone = { ...SNAPSHOT, issues: SNAPSHOT.issues.filter(({ number }) => number !== 6) };
  const page = await openSite([SNAPSHOT, gone]);
  const row = page.locator('.mod-pane .issue-row[data-number="6"]');
  await row.waitFor({ timeout: WAIT_MS });
  await expect.poll(() => row.locator('.emoji').textContent(), { timeout: WAIT_MS }).toBe('🚫');
  expect(await row.getAttribute('class')).toContain('fading');
  expect(await rowNumbers(page)).toEqual(['9', '8', '6', '5']);
  await expect.poll(() => rowNumbers(page), { timeout: 5000 }).toEqual(['9', '8', '5']);
}, 60_000);

const OPEN_SIX = { number: 6, state: 'open' };

/**
 * An issue that leaves the top of the list while still open, because it got `icebox`, never fades out as merged or
 * closed: it just goes (#2248).
 */
test('The review site drops an iceboxed issue without fading it out as closed', async () => {
  const iceboxed = { ...SNAPSHOT, issues: SNAPSHOT.issues.filter(({ number }) => number !== 6) };
  const page = await openSite([SNAPSHOT, iceboxed], LIVE, OPEN_SIX);
  await page.locator('.mod-pane .issue-row[data-number="9"]').waitFor({ timeout: WAIT_MS });
  await expect.poll(() => rowNumbers(page), { timeout: WAIT_MS }).toEqual(['9', '8', '5']);
  expect(await fadingSeen(page)).toEqual([]);
}, 60_000);

/**
 * An issue that moves under an epic leaves the top of the list but stays open. It shows under the epic and never fades
 * out as merged or closed (#2248).
 */
test('The review site shows an issue moved under an epic there, without fading it out as closed', async () => {
  const six = SNAPSHOT.issues.find(({ number }) => number === 6);
  const epic = SNAPSHOT.issues.find(({ number }) => number === 9);
  const others = SNAPSHOT.issues.filter(({ number }) => number !== 6 && number !== 9);
  const nested = { ...SNAPSHOT, issues: [{ ...epic, subIssues: [six, ...(epic?.subIssues ?? [])] }, ...others] };
  const page = await openSite([SNAPSHOT, nested], LIVE, OPEN_SIX);
  await expect.poll(() => rowNumbers(page), { timeout: WAIT_MS }).toEqual(['9', '8', '5']);
  await page.locator('.mod-pane .issue-row[data-number="9"] .disclosure').click();
  expect(await rowNumbers(page)).toContain('6');
  expect(await page.locator('.mod-pane .issue-row[data-number="6"]').getAttribute('class')).toContain('sub');
  expect(await fadingSeen(page)).toEqual([]);
}, 60_000);

/**
 * Claude Code's chat sits on the left and tf's pane on the right, beside it (#2122). The status row and list draw in
 * the right column, so the chat holds none of them and goes back to its own 24rem width.
 */
test('The review site draws the mod pane beside the chat, not inside it', async () => {
  const page = await openSite();
  await page.locator('section.pane[aria-label="tf"] .mod-pane .issue-row[data-number="9"]').waitFor({ timeout: WAIT_MS });
  expect(await page.locator('.chat .mod-pane').count()).toBe(0);
  const widths = await page.evaluate(() => ({
    chat: (document.querySelector('.chat') as HTMLElement).getBoundingClientRect().width,
    rem: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
  }));
  expect(widths.chat).toBe(24 * widths.rem);
}, 60_000);

/**
 * Kevin wants the status row on the top of the page, with the chat and the right pane side by side below it (#2181). The
 * row spans the page's full width and ends where both columns start, and neither column holds a status row of its own.
 */
test('The review site puts the status row across the top, above the chat and the pane', async () => {
  const page = await openSite();
  await page.locator('header.status-bar .status-row').waitFor({ timeout: WAIT_MS });
  expect(await page.locator('.chat .status-row, section.pane .status-row').count()).toBe(0);
  const box = async (selector: string) => {
    const found = await page.locator(selector).boundingBox();
    if (!found) {
      throw new Error(`${selector} has no box`);
    }
    return found;
  };
  const bar = await box('header.status-bar');
  const chat = await box('.chat');
  const pane = await box('section.pane[aria-label="tf"]');
  expect({ x: bar.x, y: bar.y, width: bar.width }).toEqual({ x: 0, y: 0, width: 1600 });
  expect(chat.y).toBeGreaterThanOrEqual(bar.y + bar.height);
  expect(pane.y).toBeGreaterThanOrEqual(bar.y + bar.height);
  expect(pane.x).toBeGreaterThanOrEqual(chat.x + chat.width);
}, 60_000);

/**
 * The review site opens an issue inside its tf pane, the right column, from the issue's list row, the way the mod's
 * issue view takes over its pane; back returns to the list. The standalone `/issues/<N>` page is gone (#2119). A click
 * on a row only rings it, as in the mod, and Enter opens it (#2245). Its start agent button follows the session's live
 * agents, as the mod's does (#2144). The list sits on the pane's `mod` tab, at `/mod/` (#2182).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 15_000;
const site = new URL('../../../../packages/twilight-factory/review-site/', import.meta.url);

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
    { number: 5, title: 'Agent at it', state: 'open', status: 'WORKING' },
    { number: 6, title: 'Nobody yet', state: 'open', status: 'UNCLAIMED', pullRequests: [] },
  ],
};

const detail = (number: number) => ({
  number,
  title: number === 6 ? 'Nobody yet' : 'Agent at it',
  url: `https://github.com/thekevinscott/twilightfactory/issues/${number}`,
  state: 'open',
  author: 'thekevinscott',
  labels: [],
  body: `Body of **${number}**.`,
  comments: [],
});

// The session's live agents the loop serves beside the state: #5's issue agent, in its worktree.
const LIVE = [{ description: 'issue #5', cwd: '/repo/.worktrees/issue-5' }];

// The loop is stubbed at the browser, so the page reads exactly this snapshot, these live agents and these issues.
const openSite = async (live: object[] = LIVE) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: SNAPSHOT, settings: {}, agents: [], live }) }),
  );
  await page.route('**/api/issue?*', route => {
    const number = Number(new URL(route.request().url()).searchParams.get('number'));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(detail(number)) });
  });
  await page.goto(new URL('mod/', url).href);
  await page.locator('.mod-pane .issue-row[data-number="6"]').waitFor({ timeout: WAIT_MS });
  return page;
};

const pane = (page: Page) => page.locator('section.pane[aria-label="tf"] .mod-pane');

/**
 * A click on a row rings it and keeps the list, as a click does in the mod (#873, #969); Enter then opens that issue in
 * the same pane, with start agent, and back brings the list back (#2245).
 */
test('A click on an issue row rings it, Enter opens the issue in the tf pane, and back returns to the list', async () => {
  const page = await openSite();
  await pane(page).locator('.issue-row[data-number="6"] .title').click();
  await pane(page).locator('.issue-row.ringed[data-number="6"]').waitFor({ timeout: WAIT_MS });
  expect(await pane(page).locator('.issue-view').count()).toBe(0);
  expect(await pane(page).locator('.issue-row').count()).toBe(2);

  await page.keyboard.press('Enter');
  const heading = pane(page).locator('.issue-view h2');
  await heading.waitFor({ timeout: WAIT_MS });
  expect(await heading.textContent()).toBe('#6 Nobody yet');
  expect(await pane(page).locator('.issue-view strong').textContent()).toBe('6');
  expect(await pane(page).locator('.issue-view [data-start]').textContent()).toBe('start agent');
  expect(await pane(page).locator('.issue-row').count()).toBe(0);

  await pane(page).locator('.issue-view [data-back]').click();
  await pane(page).locator('.issue-row[data-number="6"]').waitFor({ timeout: WAIT_MS });
  expect(await pane(page).locator('.issue-view').count()).toBe(0);
}, 60_000);

/** Enter on a focused row opens it, as Enter does in the mod's list; Esc goes back. */
test('Enter on an issue row opens the issue in the tf pane, and Esc returns to the list', async () => {
  const page = await openSite();
  await pane(page).locator('.issue-row[data-number="5"]').focus();
  await page.keyboard.press('Enter');
  const heading = pane(page).locator('.issue-view h2');
  await heading.waitFor({ timeout: WAIT_MS });
  expect(await heading.textContent()).toBe('#5 Agent at it');
  expect(await pane(page).locator('.issue-view [data-start]').count()).toBe(0);

  await page.keyboard.press('Escape');
  await pane(page).locator('.issue-row[data-number="5"]').waitFor({ timeout: WAIT_MS });
  expect(await pane(page).locator('.issue-view').count()).toBe(0);
}, 60_000);

/**
 * Start agent shows on an issue tf marks working when no live agent of the session is on it, as the mod's check reads
 * Claude Code's agent list rather than tf's mark (#1276, #2144). A click rings the row and Enter opens it (#2245).
 */
test("The issue view offers start agent when the session has no agent on the issue, whatever tf's mark", async () => {
  const page = await openSite([]);
  await pane(page).locator('.issue-row[data-number="5"] .title').click();
  await pane(page).locator('.issue-row.ringed[data-number="5"]').waitFor({ timeout: WAIT_MS });
  await page.keyboard.press('Enter');
  const heading = pane(page).locator('.issue-view h2');
  await heading.waitFor({ timeout: WAIT_MS });
  expect(await heading.textContent()).toBe('#5 Agent at it');
  expect(await pane(page).locator('.issue-view [data-start]').textContent()).toBe('start agent');
}, 60_000);

/**
 * A start agent press the loop refuses keeps the issue on screen with the failure beside it, and the pane's next
 * poll doesn't clear it, so the message can be read (#2250). With no kind of failure in the answer it reads as the mod's
 * crashed label, never the loop's error text (#835, #2278). A click rings the row and Enter opens it (#2245).
 */
test('A failed agent start stays on screen beside the issue', async () => {
  const page = await openSite();
  await page.route('**/api/issues/6/start', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'boom' }) }));
  await pane(page).locator('.issue-row[data-number="6"] .title').click();
  await pane(page).locator('.issue-row.ringed[data-number="6"]').waitFor({ timeout: WAIT_MS });
  await page.keyboard.press('Enter');
  await pane(page).locator('.issue-view [data-start]').waitFor({ timeout: WAIT_MS });
  await pane(page).locator('.issue-view [data-start]').click();
  await expect.poll(() => pane(page).locator('.issue-view').textContent(), { timeout: WAIT_MS }).toContain('no agent');

  // A poll rereads the issue and redraws before it schedules the next, so the next pane read comes after that redraw.
  await page.waitForResponse('**/api/issue?*', { timeout: WAIT_MS });
  await page.waitForRequest('**/api/pane*', { timeout: WAIT_MS });
  const view = pane(page).locator('.issue-view');
  expect(await view.locator('h2').textContent()).toBe('#6 Nobody yet');
  expect(await view.locator('strong').textContent()).toBe('6');
  expect(await view.locator('.start-failure').textContent()).toBe('tf: no agent on #6: crashed');
  expect(await page.content()).not.toContain('boom');
}, 60_000);

/**
 * A refused start that names its kind shows the mod's fixed label for that kind, as the mod's toast does for a
 * refused agent, and still no error text from the loop (#835, #2278). A click rings the row and Enter opens it (#2245).
 */
test.each([
  ['denied', 'denied'],
  ['hook-refused', 'a hook or permission rule refused it'],
  ['refused', 'read-only: another session is active'],
])(
  'A failed agent start of kind %s shows the mod label for it',
  async (kind, label) => {
    const page = await openSite();
    await page.route('**/api/issues/6/start', route =>
      route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'boom', kind }) }),
    );
    await pane(page).locator('.issue-row[data-number="6"] .title').click();
    await pane(page).locator('.issue-row.ringed[data-number="6"]').waitFor({ timeout: WAIT_MS });
    await page.keyboard.press('Enter');
    await pane(page).locator('.issue-view [data-start]').waitFor({ timeout: WAIT_MS });
    await pane(page).locator('.issue-view [data-start]').click();
    const failure = pane(page).locator('.issue-view .start-failure');
    await failure.waitFor({ timeout: WAIT_MS });
    expect(await failure.textContent()).toBe(`tf: no agent on #6: ${label}`);
    expect(await page.content()).not.toContain('boom');
  },
  60_000,
);

/**
 * The loop answers a start press once it adds `claim`; the mod's spawn runs later and may refuse it, writing the kind
 * to the agent's state file, which the pane's snapshot carries on the issue's row. The browser then shows the mod's
 * toast with that kind's label, never the refusal's text (#835, #2395). A click rings the row and Enter opens it (#2245).
 */
test('A start the mod refuses after the loop accepted it shows the mod label for its kind', async () => {
  const page = await openSite();
  let pressed = false;
  await page.route('**/api/issues/6/start', route => {
    pressed = true;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  await page.route('**/api/pane*', route => {
    const issues = SNAPSHOT.issues.map(issue =>
      pressed && issue.number === 6 ? { ...issue, refusal: { kind: 'hook-refused', text: 'boom from the hook' } } : issue,
    );
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ state: { ...SNAPSHOT, issues }, settings: {}, agents: [], live: LIVE }),
    });
  });
  await pane(page).locator('.issue-row[data-number="6"] .title').click();
  await pane(page).locator('.issue-row.ringed[data-number="6"]').waitFor({ timeout: WAIT_MS });
  await page.keyboard.press('Enter');
  await pane(page).locator('.issue-view [data-start]').waitFor({ timeout: WAIT_MS });
  await pane(page).locator('.issue-view [data-start]').click();
  const failure = pane(page).locator('.issue-view .start-failure');
  await expect
    .poll(() => failure.count().then(count => (count ? failure.textContent() : undefined)), { timeout: WAIT_MS })
    .toBe('tf: no agent on #6: a hook or permission rule refused it');
  expect(await page.content()).not.toContain('boom from the hook');
}, 60_000);

/** The issue view lives only in the pane now, so the site ships no separate issue page. */
test('The review site has no standalone issue page', () => {
  expect(existsSync(new URL('issue.html', site))).toBe(false);
});

/**
 * A failed issue read shows the mod's fixed label, as the mod's issue view does, never the loop's error text (#835,
 * #2285). A click rings the row and Enter opens it (#2245).
 */
test('A failed issue read shows a fixed label, not the loop error text', async () => {
  const page = await openSite();
  await page.route('**/api/issue?*', route => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'boom' }) }));
  await pane(page).locator('.issue-row[data-number="6"] .title').click();
  await pane(page).locator('.issue-row.ringed[data-number="6"]').waitFor({ timeout: WAIT_MS });
  await page.keyboard.press('Enter');
  const failed = pane(page).locator('.issue-view .empty');
  await failed.filter({ hasNotText: 'Loading' }).waitFor({ timeout: WAIT_MS });
  expect(await failed.textContent()).toBe('tf crashed');
  expect(await page.content()).not.toContain('boom');
}, 60_000);

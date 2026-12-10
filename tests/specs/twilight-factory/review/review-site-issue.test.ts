/**
 * The review site opens an issue the way the mod's issue view does: its title, byline, body and comments, a back
 * control, and a start agent button that asks tf's loop to start one (#2105). It offers start agent exactly when the mod
 * does, from the issue rows in the loop's pane snapshot (#2120). Read from the issue as the site's tf pane opens it,
 * and its start sent to a running loop (#2370).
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

const serve = (cwd: string, env: NodeJS.ProcessEnv = process.env) => {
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

const detail = (extra: Record<string, unknown> = {}) => ({
  number: 42,
  title: 'Open an issue in the browser',
  url: 'https://github.com/thekevinscott/twilightfactory/issues/42',
  state: 'open',
  author: 'thekevinscott',
  labels: ['mod'],
  body: 'Show it **like the mod**.',
  comments: [{ author: 'thekevinbot', createdAt: '2026-12-08T10:00:00Z', body: 'On it.' }],
  ...extra,
});

// Issue 42's row in the pane snapshot, as the loop's /pane read lists it.
const row = (extra: Record<string, unknown> = {}) => ({
  number: 42,
  title: 'Open an issue in the browser',
  state: 'open',
  status: 'UNCLAIMED',
  pullRequests: [],
  ...extra,
});

// The site's tf pane with the loop stubbed at the browser, #42 rung by a click and opened with Enter (#2245). `epic` opens that epic first, so its
// sub-issue rows show; `live` are the session's agents at work. Returns the opened issue's markup.
const opened = async (issues: Record<string, unknown>[], shown = detail(), epic?: number, live: Record<string, unknown>[] = []) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const state = { builtAt: new Date().toISOString(), main: { state: 'STOP' }, issues };
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state, settings: {}, agents: [], live }) }),
  );
  await page.route('**/api/issue?*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(shown) }));
  await page.goto(new URL('mod/', url).href);
  const pane = page.locator('section.pane[aria-label="tf"] .mod-pane');
  if (epic !== undefined) {
    await pane.locator(`[data-epic="${epic}"]`).click({ timeout: WAIT_MS });
  }
  await pane.locator('.issue-row[data-number="42"] .title').click({ timeout: WAIT_MS });
  await pane.locator('.issue-row.ringed[data-number="42"]').waitFor({ timeout: WAIT_MS });
  await page.keyboard.press('Enter');
  await pane.locator('.issue-view h2').waitFor({ timeout: WAIT_MS });
  return pane.locator('.issue-view').innerHTML();
};

/** The page's markup, built from the loop's issue read, as the mod's issue tab shows it. */
describe('The issue page', () => {
  /** An open issue nothing closes yet can take an agent, so the page offers one beside back, as the mod's view does. */
  test('shows the issue with back and start agent', async () => {
    const shown = await opened([row()]);
    expect(shown).toContain('#42 Open an issue in the browser');
    expect(shown).toContain('thekevinscott · mod');
    expect(shown).toContain('<strong>like the mod</strong>');
    expect(shown).toContain('thekevinbot 2026-12-08');
    expect(shown).toContain('On it.');
    expect(shown).toMatch(/<button[^>]*data-back[^>]*>Esc back<\/button>/);
    expect(shown).toMatch(/<button[^>]*data-start[^>]*>start agent<\/button>/);
  }, 60_000);

  /** A pull request that closes the issue gets its own agent from tf, so the page offers none here (#938). */
  test('offers no start agent once a pull request closes the issue', async () => {
    const shown = await opened([row({ pullRequests: [43] })]);
    expect(shown).toContain('#42 Open an issue in the browser');
    expect(shown).not.toContain('data-start');
  }, 60_000);

  /** A closed issue has nothing to start. */
  test('offers no start agent on a closed issue', async () => {
    expect(await opened([row({ state: 'closed', status: 'MERGED' })], detail({ state: 'closed' }))).not.toContain('data-start');
  }, 60_000);

  /** Agents work an epic's sub-issues, never the epic, so the mod offers none on one and neither does the page (#1028, #2120). */
  test('offers no start agent on an epic', async () => {
    const epic = row({ subIssues: [{ number: 43, title: 'A part', state: 'open', status: 'UNCLAIMED', pullRequests: [] }] });
    const shown = await opened([epic]);
    expect(shown).toContain('#42 Open an issue in the browser');
    expect(shown).not.toContain('data-start');
  }, 60_000);

  /** An agent already at work on the issue needs no second one, so the page offers none, as the mod doesn't (#1276, #2120). */
  test('offers no start agent while an agent works on the issue', async () => {
    const shown = await opened([row({ status: 'WORKING' })], detail(), undefined, [{ cwd: '/repo/.worktrees/issue-42', description: 'issue #42' }]);
    expect(shown).toContain('#42 Open an issue in the browser');
    expect(shown).not.toContain('data-start');
  }, 60_000);

  /** A sub-issue is found under its epic in the snapshot, as the mod finds it, and can take an agent (#2120). */
  test('offers start agent on an open sub-issue', async () => {
    const epic = { number: 7, title: 'The epic', state: 'open', status: 'UNCLAIMED', pullRequests: [], subIssues: [row()] };
    expect(await opened([epic], detail(), 7)).toMatch(/<button[^>]*data-start[^>]*>start agent<\/button>/);
  }, 60_000);
});

/**
 * The page acts through tf's loop: its start agent posts there, and the loop claims the issue. Sent through the review
 * server to a running loop, which labels the issue `claim` on GitHub.
 */
test("POST /issues/<N>/start on tf's loop claims that issue", async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('claim/issue', log), GH_TOKEN: 'gho_issue_start' });
  const url = await serve(cwd, env);

  const answer = await fetch(`${url}api/issues/12/start`, { method: 'POST' });
  expect(answer.status).toBe(200);
  const labeled = requestLog(loopLog(log)).filter(({ method, url: sent }) => method === 'POST' && sent.endsWith('/labels'));
  expect(labeled.map(({ url: sent }) => new URL(sent).pathname)).toEqual(['/repos/thekevinscott/twilightfactory/issues/12/labels']);
}, 60_000);

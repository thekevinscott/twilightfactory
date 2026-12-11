/**
 * The review site's mod pane takes the mod pane's keys (#2104), part of the epic that makes the site a browser copy of
 * Claude Code with the pane. Up from an empty prompt takes the pane, the arrows move its ring, Enter opens the issue in
 * the pane (#2119), and the row keys start an agent, close, discuss and expand as mod/hooks/keys.ts does, through tf's
 * loop at /api. A click opens a row's issue and back returns to the list with that row ringed (#2647), and the command
 * bar under the list does each key's work, so the mouse reaches all of it. The loop's side runs a real loop (#2370).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

// tf's /state: an epic, an issue tf asks Kevin about with a pull request, one nobody has started, and an agent at work.
const SNAPSHOT = {
  builtAt: new Date().toISOString(),
  repo: 'acme/widgets',
  main: { state: 'STOP' },
  issues: [
    { number: 5, title: 'Agent at it', state: 'open', status: 'WORKING' },
    { number: 6, title: 'Nobody yet', state: 'open', status: 'UNCLAIMED' },
    { number: 8, title: 'Asks Kevin', state: 'open', status: 'NEEDS_KEVIN', pullRequests: [13], asking: true },
    {
      number: 9,
      title: 'An epic',
      state: 'open',
      status: 'WORKING',
      subIssues: [{ number: 10, title: 'In review', state: 'open', status: 'PR', pullRequests: [12] }],
    },
  ],
};

interface Posted {
  url: string;
  body: string;
}

// The loop is stubbed at the browser: the page reads this snapshot, and every POST it sends is recorded.
const openSite = async () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const posted: Posted[] = [];
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: SNAPSHOT, settings: {}, agents: [] }) }),
  );
  await page.route(/\/api\/issues\/\d+\/\w+/, route => {
    const { pathname, search } = new URL(route.request().url());
    posted.push({ url: `${pathname}${search}`, body: route.request().postData() ?? '' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await page.route('**/api/issue?*', route => {
    const number = Number(new URL(route.request().url()).searchParams.get('number'));
    const issue = SNAPSHOT.issues.find(each => each.number === number);
    const detail = { number, title: issue?.title ?? '', url: '', state: 'open', author: 'kevin', labels: [], body: '', comments: [] };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(detail) });
  });
  await page.route('**/api/chat', route => {
    posted.push({ url: '/api/chat', body: route.request().postData() ?? '' });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ reply: 'It asks this.', session: 's' }) });
  });
  await page.goto(new URL('mod/', url).href);
  await page.locator('.mod-pane .issue-row[data-number="9"]').waitFor({ timeout: WAIT_MS });
  return { page, posted };
};

const ringed = (page: Page) => page.locator('.status-bar .ringed, .mod-pane .ringed').evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.ring));

const rowNumbers = (page: Page) => page.locator('.mod-pane .issue-row').evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.number));

const openedIssue = async (page: Page) => {
  const heading = page.locator('.mod-pane .issue-view h2');
  await heading.waitFor({ timeout: WAIT_MS });
  return heading.textContent();
};

const takePane = async (page: Page) => {
  await page.locator('.chat textarea').focus();
  await page.keyboard.press('ArrowUp');
};

/** The keys, from the prompt: each does what the terminal pane's does. */
describe('The browser pane takes the mod pane keys', () => {
  /** Up from the empty prompt rings the newest open issue; the arrows move the ring and Enter opens the issue in the pane. */
  test('Up takes the pane, arrows move the ring and Enter opens the issue', async () => {
    const { page } = await openSite();
    await takePane(page);
    expect(await ringed(page)).toEqual(['#9']);
    await page.keyboard.press('ArrowDown');
    expect(await ringed(page)).toEqual(['#8']);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    expect(await ringed(page)).toEqual(['status']);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    expect(await ringed(page)).toEqual(['#6']);
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA');
    await takePane(page);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    expect(await openedIssue(page)).toBe('#8 Asks Kevin');
    await page.keyboard.press('Escape');
    await page.locator('.mod-pane .issue-row[data-number="8"]').waitFor({ timeout: WAIT_MS });
    expect(await ringed(page)).toEqual(['#8']);
  }, 60_000);

  /** Up with text in the prompt stays in the prompt, as Claude Code's own history key does. */
  test('Up with text in the prompt leaves the pane alone', async () => {
    const { page } = await openSite();
    await page.locator('.chat textarea').fill('hello');
    await page.keyboard.press('ArrowUp');
    expect(await ringed(page)).toEqual([]);
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA');
  }, 60_000);

  /** a starts an agent, x closes the issue with its pull requests, e opens the epic and d asks the chat to explain. */
  test('The row keys act through the loop', async () => {
    const { page, posted } = await openSite();
    await takePane(page);
    await page.keyboard.press('e');
    expect(await rowNumbers(page)).toEqual(['9', '10', '8', '6', '5']);
    expect(await ringed(page)).toEqual(['#9']);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('x');
    await page.keyboard.press('d');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('a');
    await expect
      .poll(() => posted.map(({ url }) => url), { timeout: WAIT_MS })
      .toEqual(['/api/issues/8/close?pullRequests=13', '/api/chat', '/api/issues/6/start']);
    expect(JSON.parse(posted[1]?.body ?? '{}').message).toMatch(
      /^Kevin pressed d to discuss the question tf is asking him on #8 "Asks Kevin": https:\/\/github\.com\/acme\/widgets\/issues\/8/,
    );
  }, 60_000);
});

// The mouse rings a row: a click opens its issue (#2647), and back returns to the list with that row ringed.
const ringByClick = async (page: Page, number: number) => {
  await page.locator(`.mod-pane .issue-row[data-number="${number}"] .title`).click();
  await page.locator('.mod-pane .issue-view [data-back]').click();
  await page.locator(`.mod-pane .issue-row.ringed[data-number="${number}"]`).waitFor({ timeout: WAIT_MS });
};

/** The mouse: a row rung by a click and back keeps the list (#2647), and the command bar does the row keys. */
test('A click and back ring a row and the command bar does its keys', async () => {
  const { page, posted } = await openSite();
  await ringByClick(page, 6);
  expect(await ringed(page)).toEqual(['#6']);
  expect(await page.locator('.mod-pane .issue-view').count()).toBe(0);
  expect(await page.locator('.mod-pane .command-bar button').allInnerTexts()).toEqual(['a start an agent', 'x close']);
  await page.locator('.mod-pane .command-bar button[data-key="a"]').click();
  await expect.poll(() => posted.map(({ url }) => url), { timeout: WAIT_MS }).toEqual(['/api/issues/6/start']);

  await ringByClick(page, 9);
  expect(await ringed(page)).toEqual(['#9']);
  await page.locator('.mod-pane .command-bar button[data-key="e"]').click();
  expect(await rowNumbers(page)).toEqual(['9', '10', '8', '6', '5']);
}, 60_000);

/**
 * x reaches tf's loop: POST /issues/<N>/close closes the issue and the pull requests the page names. Sent through the
 * review server to a running loop, read from the requests the loop sends GitHub (#2370).
 */
test("POST /issues/<N>/close on tf's loop closes that issue", async () => {
  const fixture = mkdtempSync(path.join(tmpdir(), 'tf-close-through-loop-'));
  const repo = path.join(fixture, 'api.github.com', 'repos', 'thekevinscott', 'twilightfactory');
  const answers: Record<string, unknown> = {
    'issues.json': [],
    'pulls.json': [],
    'actions/workflows/tests.yml/runs.json': { total_count: 0, workflow_runs: [] },
    'pulls?head=thekevinscott:issue-42.json': [],
    'pulls/13.json': { number: 13, state: 'closed' },
    'pulls/14.json': { number: 14, state: 'closed' },
    'issues/42.json': { number: 42, state: 'closed' },
  };
  for (const [file, answer] of Object.entries(answers)) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), JSON.stringify(answer));
  }
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture, log), GH_TOKEN: 'gho_close_loop' });
  const url = await serve(cwd, env);

  const answer = await fetch(`${url}api/issues/42/close?pullRequests=13,14`, { method: 'POST' });
  expect(answer.status).toBe(200);
  const patched = requestLog(loopLog(log))
    .filter(({ method }) => method === 'PATCH')
    .map(({ url: sent }) => new URL(sent).pathname.replace('/repos/thekevinscott/twilightfactory/', ''));
  expect(patched).toEqual(['pulls/13', 'pulls/14', 'issues/42']);
}, 60_000);

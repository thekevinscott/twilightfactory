/**
 * The review site's mod pane gains the terminal pane's search, status menu and toasts (#2109), part of the epic that
 * makes the site a browser copy of Claude Code with the pane. / opens a search field that narrows the issue list as
 * mod/hooks/search.tsx does, the status button opens the run menu of mod/hooks/menu.tsx and starts a plain run through
 * tf's loop, and what tf says shows as toasts that go away: the pane's own answers, and the loop's notices in the fixed
 * words mod/hooks/notices.ts shows, never a process's output. The status row sits in the page's top row (#2181). The
 * pane is the right column's `mod` tab, at `/mod/` (#2182).
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, onTestFinished, test } from 'vitest';
import { askLoop, serveActiveSession, socketPath } from '../../../../packages/twilight-factory/src/active-session.ts';

const WAIT_MS = 15_000;

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const servers: { close: () => void }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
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

// The loop's notice stream, as server-sent events: one tf's reasons, one with git's output in it, and one for a row.
const NOTICES = ['notice: pulled main', 'notice: did not pull main: fatal: bad object deadbeef', 'notice: #12 merged'];

// The loop is stubbed at the browser: the page reads the snapshot and the notices, and every POST it sends is recorded.
const openSite = async ({ notices = [] as string[] } = {}) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const url = await serve(cwd);
  const page: Page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  onTestFinished(() => page.close());
  const posted: string[] = [];
  await page.route('**/api/pane*', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ state: SNAPSHOT, settings: {}, agents: [] }) }),
  );
  const events = notices.map(line => `data: ${line}\n\n`).join('');
  await page.route('**/api/notices', route => route.fulfill({ status: 200, contentType: 'text/event-stream', body: `retry: 600000\n\n${events}` }));
  await page.route(/\/api\/(?:issues\/\d+\/\w+|dispatch)/, route => {
    const { pathname, search } = new URL(route.request().url());
    posted.push(`${pathname}${search}`);
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  await page.goto(new URL('mod/', url).href);
  await page.locator('.mod-pane .issue-row[data-number="9"]').waitFor({ timeout: WAIT_MS });
  return { page, posted };
};

const ringed = (page: Page) => page.locator('.status-bar .ringed, .mod-pane .ringed').evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.ring));

const rowNumbers = (page: Page) => page.locator('.mod-pane .issue-row').evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.number));

const toasts = (page: Page) => page.locator('.mod-pane .toast').allInnerTexts();

const takePane = async (page: Page) => {
  await page.locator('.chat textarea').focus();
  await page.keyboard.press('ArrowUp');
};

/** The pane's search, menu and toasts, each as the terminal pane has it. */
describe("The browser pane has the mod pane's search, menu and toasts", () => {
  /**
   * / opens the search field; typing narrows the list to issues whose number or title holds the text, or one of whose
   * sub-issues does, and never reaches the row keys. Enter rings the first row left; Escape closes the field and shows
   * the whole list again.
   */
  test('/ searches the issue list', async () => {
    const { page, posted } = await openSite();
    await takePane(page);
    await page.keyboard.press('/');
    const field = page.locator('.mod-pane .pane-search input');
    await field.waitFor({ timeout: WAIT_MS });
    expect(await page.evaluate(() => document.activeElement?.closest('.pane-search') !== null)).toBe(true);
    await page.keyboard.type('review');
    expect(await rowNumbers(page)).toEqual(['9']);
    await field.fill('');
    await page.keyboard.type('nobody');
    expect(await rowNumbers(page)).toEqual(['6']);
    await page.keyboard.press('Enter');
    expect(await ringed(page)).toEqual(['#6']);
    await page.keyboard.press('/');
    await page.keyboard.press('Escape');
    await field.waitFor({ state: 'hidden', timeout: WAIT_MS });
    expect(await rowNumbers(page)).toEqual(['9', '8', '6', '5']);
    expect(posted).toEqual([]);
  }, 60_000);

  /**
   * The status button, or Enter on the ringed status row, opens the run menu; its one item starts a plain run on main
   * through the loop, and tf's answer shows as a toast that goes away. Escape shuts the menu.
   */
  test('The status menu starts a plain run and toasts the answer', async () => {
    const { page, posted } = await openSite();
    await takePane(page);
    await page.keyboard.press('ArrowUp');
    expect(await ringed(page)).toEqual(['status']);
    await page.keyboard.press('Enter');
    const item = page.locator('.mod-pane .run-menu').getByRole('button', { name: 'trigger plain run' });
    const items = page.locator('.mod-pane .run-menu button');
    await item.waitFor({ timeout: WAIT_MS });
    expect(await items.allInnerTexts()).toEqual(['trigger plain run']);
    await page.keyboard.press('Escape');
    await item.waitFor({ state: 'detached', timeout: WAIT_MS });

    await page.locator('header.status-bar .status-row [data-action="status"]').click();
    await item.click();
    await expect.poll(() => posted, { timeout: WAIT_MS }).toEqual(['/api/dispatch?kind=plain']);
    await expect.poll(() => toasts(page), { timeout: WAIT_MS }).toEqual(['tf: started a plain run on main']);
    expect(await items.count()).toBe(0);
    await expect.poll(() => toasts(page), { timeout: WAIT_MS }).toEqual([]);
  }, 60_000);

  /** The loop's notices show as toasts in tf's fixed words; one that names a row, and any process output, stay out. */
  test("The loop's notices show as toasts", async () => {
    const { page } = await openSite({ notices: NOTICES });
    await expect.poll(() => toasts(page), { timeout: WAIT_MS }).toEqual(['tf: pulled main', 'tf: did not pull main']);
  }, 60_000);
});

/** tf's loop answers the menu and the notices: POST /dispatch starts a plain run, and GET /notices streams its notices. */
test("tf's loop starts a plain run and streams its notices", async () => {
  process.env.XDG_RUNTIME_DIR = mkdtempSync(path.join(tmpdir(), 'tf-runtime-'));
  const repo = 'thekevinscott/pane-menu';
  const dispatched: string[] = [];
  const listeners = new Set<(line: string) => void>();
  const reads = {
    state: async () => ({}),
    status: async () => [],
    dispatch: async (kind: string) => {
      dispatched.push(kind);
      return {};
    },
    notices: (listener: (line: string) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  servers.push(serveActiveSession(repo, reads));
  await expect
    .poll(() =>
      askLoop(repo, 'GET', '/status').then(
        ({ status }) => status,
        () => undefined,
      ),
    )
    .toBe(200);

  expect((await askLoop(repo, 'POST', '/dispatch?kind=plain')).status).toBe(200);
  // biome-ignore lint/security/noSecrets: a run kind, not a secret.
  expect((await askLoop(repo, 'POST', '/dispatch?kind=measured')).status).not.toBe(200);
  expect(dispatched).toEqual(['plain']);

  const streamed = await new Promise<string>((resolve, reject) => {
    const req = request({ socketPath: socketPath(repo), method: 'GET', path: '/notices' }, res => {
      expect(res.headers['content-type']).toBe('text/event-stream');
      let data = '';
      res.on('data', (chunk: Buffer) => {
        data += chunk.toString();
        if (data.includes('pulled main')) {
          req.destroy();
          resolve(data);
        }
      });
      for (const listener of listeners) {
        listener('notice: pulled main');
      }
    });
    req.on('error', reject);
    req.end();
  });
  expect(streamed).toContain('data: notice: pulled main\n\n');
  await expect.poll(() => listeners.size).toBe(0);
}, 20_000);

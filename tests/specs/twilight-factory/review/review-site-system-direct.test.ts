/**
 * Opening the system tab's URL straight from the address bar, or reloading it, draws the tab as clicking it does
 * (#3225). On a real repository the loop takes many seconds to build the tab's first view, and meanwhile the tab
 * showed an empty board, which read as a page that never loads.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';
import { RECORDS_OPERATION, recordsFromDetails } from '../../../pull-request-records.ts';

const WAIT_MS = 20_000;
const REPO = 'thekevinscott/twilightfactory';

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

const serve = (cwd: string, env: Record<string, string | undefined>) => {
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

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

const head = (cwd: string, number: number) => {
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  writeFileSync(path.join(cwd, `pr-${number}.txt`), `${number}\n`);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', `pull request #${number}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

const pull = (number: number, sha: string) => ({
  number,
  node_id: `PR_node${number}`,
  title: `Pull request ${number}`,
  body: null,
  html_url: `https://github.com/${REPO}/pull/${number}`,
  draft: false,
  user: { login: 'thekevinbot' },
  head: { ref: `issue-${number}`, sha },
  base: { ref: 'main' },
  labels: [],
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  closed_at: null,
  merged_at: null,
  auto_merge: null,
});

const write = (dir: string, file: string, body: unknown) => {
  const at = path.join(dir, 'api.github.com', file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, JSON.stringify(body));
};

// Open pull requests waiting for a train, and no train.
const setUp = () => {
  const cwd = gitRepo();
  const heads = Object.fromEntries([13].map(number => [number, head(cwd, number)]));
  git(cwd, 'checkout', '-q', 'main');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const fixture = (open: number[]) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tf-system-direct-fixture-'));
    const pulls = open.map(number => pull(number, heads[number] ?? ''));
    write(dir, `repos/${REPO}/pulls.json`, pulls);
    const details = Object.fromEntries(
      open.map(number => [
        `pr${number}`,
        { number, title: `Pull request ${number}`, body: '', mergeable: 'MERGEABLE', closingIssuesReferences: { nodes: [] } },
      ]),
    );
    write(dir, 'graphql#PullRequestDetails.json', { data: { repository: details } });
    write(dir, `${RECORDS_OPERATION}.json`, recordsFromDetails(REPO, pulls, details));
    return dir;
  };
  return { cwd, fixture };
};

const queued = 'section.apart li.cell[data-pull="13"]';

// Notes every moment the shown system tab holds a board with nothing in it.
const watchBlank = () => {
  const seen = { blank: false };
  Object.assign(globalThis, { tfBlank: seen });
  new MutationObserver(() => {
    const board = document.querySelector('#trains .board');
    const shown = document.querySelector('.tab[data-tab="trains"]:not([hidden])');
    if (shown && board && board.childElementCount === 0 && (board.textContent ?? '').trim() === '') {
      seen.blank = true;
    }
  }).observe(document, { childList: true, subtree: true, attributes: true });
};

/** A direct load of the system tab's URL draws it, never a blank tab (#3225). */
describe('The system tab opened by its URL', () => {
  /**
   * `/trains`, typed with no trailing slash, says it is loading until the loop's view arrives, then draws the board with
   * its waiting pull request. At no point is the open tab an empty board.
   */
  test('Loading /trains directly is never blank and draws the trains tab', async () => {
    const { cwd, fixture } = setUp();
    const { log } = await proxyRequests();
    const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture([13]), log), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage();
    onTestFinished(() => page.close());
    await page.addInitScript(watchBlank);
    await page.goto(new URL('/trains', url).href);

    await page.locator(queued).waitFor({ timeout: WAIT_MS });
    expect(await page.locator('nav[aria-label="tabs"] a[aria-current="page"]').getAttribute('data-tab')).toBe('trains');
    expect(await page.evaluate(() => (globalThis as unknown as { tfBlank: { blank: boolean } }).tfBlank.blank)).toBe(false);
  }, 90_000);

  /** Reloading the open system tab draws it again, and is never blank either. */
  test('Reloading the system tab is never blank and draws it again', async () => {
    const { cwd, fixture } = setUp();
    const { log } = await proxyRequests();
    const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture([13]), log), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage();
    onTestFinished(() => page.close());
    await page.addInitScript(watchBlank);
    await page.goto(new URL('/trains', url).href);
    await page.locator(queued).waitFor({ timeout: WAIT_MS });

    await page.reload();

    await page.locator(queued).waitFor({ timeout: WAIT_MS });
    expect(await page.evaluate(() => (globalThis as unknown as { tfBlank: { blank: boolean } }).tfBlank.blank)).toBe(false);
  }, 90_000);
});

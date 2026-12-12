/**
 * The system tab shows every issue tf is working on, from the moment its agent's worktree exists, before it has a pull
 * request (#2568). Once its pull request opens, the issue shows once, on that pull request's circle in the queued column.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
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

const write = (dir: string, file: string, body: unknown) => {
  const at = path.join(dir, 'api.github.com', file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, JSON.stringify(body));
};

const issue = (number: number, title: string) => ({
  number,
  title,
  body: '',
  html_url: `https://github.com/${REPO}/issues/${number}`,
  state: 'open',
  user: { login: 'thekevinscott' },
  labels: [],
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  closed_at: null,
});

const pull = (number: number, title: string, ref: string, sha: string) => ({
  number,
  node_id: `PR_node${number}`,
  title,
  body: 'Fixes #30',
  html_url: `https://github.com/${REPO}/pull/${number}`,
  draft: false,
  user: { login: 'thekevinbot' },
  head: { ref, sha },
  base: { ref: 'main' },
  labels: [],
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  closed_at: null,
  merged_at: null,
  auto_merge: null,
});

// Issue #30 is open with tf's worktree for it in the repo; with `opened`, its pull request #31 is open too.
const setUp = () => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  git(cwd, 'worktree', 'add', '-q', path.join('.worktrees', 'issue-30'), '-b', 'issue-30');
  const head = git(cwd, 'rev-parse', 'HEAD');
  const fixture = (opened: boolean) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tf-system-working-'));
    const repo = `repos/${REPO}`;
    write(dir, `${repo}/issues.json`, [issue(30, 'Show working issues')]);
    write(dir, `${repo}/issues/30/comments.json`, []);
    const pulls = opened ? [pull(31, 'Show working issues', 'issue-30', head)] : [];
    write(dir, `${repo}/pulls.json`, pulls);
    const details = opened
      ? {
          pr31: {
            number: 31,
            title: 'Show working issues',
            body: 'Fixes #30',
            mergeable: 'MERGEABLE',
            closingIssuesReferences: { nodes: [{ number: 30 }] },
          },
        }
      : {};
    write(dir, 'graphql#PullRequestDetails.json', { data: { repository: details } });
    // The system tab reads them, and the issue, from tf's store, which these reads fill (#3390).
    write(dir, `${RECORDS_OPERATION}.json`, recordsFromDetails(REPO, pulls, details));
    return dir;
  };
  return { cwd, fixture };
};

const issueCells = (page: Page, number: number) => page.locator('.board li.cell', { has: page.locator(`a.issue[href$="/issues/${number}"]`) });

/** An issue tf is working on shows on the system tab, with or without a pull request, and never twice. */
describe.skip('Working issues on the system tab', () => {
  /** Its agent's worktree is enough for a circle; its pull request then takes the issue over, in the queued column. */
  test('An issue with an agent and no pull request shows as its own circle, then once on its pull request', async () => {
    const { cwd, fixture } = setUp();
    const { log } = await proxyRequests();
    const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture(false), log), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage();
    onTestFinished(() => page.close());
    await page.goto(new URL('/trains/', url).href);

    const working = page.locator('section.working li.cell[data-issue="30"]');
    await working.waitFor({ timeout: WAIT_MS });
    expect(await working.locator('a.issue').getAttribute('href')).toBe(`https://github.com/${REPO}/issues/30`);
    expect(await working.getAttribute('title')).toBe('Show working issues');

    // Like the queued column (#2573), the working column is no card: no heading, border or background, its circles at the board's left.
    const column = page.locator('section.working');
    expect(await column.locator('h2').count()).toBe(0);
    const look = await column.evaluate(node => {
      const style = getComputedStyle(node);
      return {
        border: style.borderInlineStartStyle,
        background: style.backgroundColor,
        list: getComputedStyle(node.querySelector('ul') as Element).flexDirection,
      };
    });
    expect(look).toEqual({ border: 'none', background: 'rgba(0, 0, 0, 0)', list: 'column' });
    const board = await page.locator('.board').boundingBox();
    const circle = await working.boundingBox();
    expect(circle && board && circle.x - board.x).toBeLessThan(30);

    proxyEnv(fixture(true), log);
    await page.locator('section.apart li.cell[data-pull="31"]').waitFor({ timeout: WAIT_MS });
    expect(await issueCells(page, 30).count()).toBe(1);
    expect(await page.locator('section.apart li.cell[data-pull="31"] a.issue').getAttribute('href')).toBe(`https://github.com/${REPO}/issues/30`);
    expect(await page.locator('section.working').count()).toBe(0);
  }, 90_000);
});

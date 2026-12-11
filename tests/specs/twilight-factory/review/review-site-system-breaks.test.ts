/**
 * The system tab shows how often pull requests break trains (#2817): over the last 24 hours, how many pull requests
 * rode a train, how many were named culprits, and how many trains failed. tf derives these from the trains' runs and
 * the train merges in git, with nothing stored, so Kevin can see at a glance whether broken pull requests are rising.
 * The runs come from tf's local copy of every Actions run, read through dirsql, not from a watch of their own (#2827).
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, onTestFinished, test } from 'vitest';

const WAIT_MS = 20_000;
const REPO = 'thekevinscott/twilightfactory';
const HOUR_MS = 60 * 60 * 1000;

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

// A pull request's head: one commit on main adding a file of its own.
const head = (cwd: string, number: number) => {
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  writeFileSync(path.join(cwd, `pr-${number}.txt`), `${number}\n`);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', `pull request #${number}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

// A train's head as tf builds it: main with each rider merged in with --no-ff, under tf's merge message.
const built = (cwd: string, heads: Record<number, string>, riders: number[], fix: boolean) => {
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  for (const rider of riders) {
    const message = fix ? `Fix train: pull request #${rider}` : `Train: pull request #${rider} from issue-${rider}`;
    git(cwd, 'merge', '-q', '--no-ff', '-m', message, heads[rider] ?? '');
  }
  return git(cwd, 'rev-parse', 'HEAD');
};

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const run = (id: number, branch: string, sha: string, conclusion: string, created: string, pull?: number) => ({
  id,
  name: 'Train tests',
  path: '.github/workflows/train-tests.yml',
  event: 'pull_request',
  status: 'completed',
  conclusion,
  head_sha: sha,
  head_branch: branch,
  display_title: branch,
  html_url: `https://github.com/${REPO}/actions/runs/${id}`,
  created_at: created,
  run_started_at: created,
  updated_at: created,
  pull_requests: pull ? [{ number: pull, head: { ref: branch, sha }, base: { ref: 'main', sha } }] : [],
});

const write = (dir: string, file: string, body: unknown) => {
  const at = path.join(dir, 'api.github.com', file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, JSON.stringify(body));
};

// In the last day: train #20 passed with #11 and #12; train #21 failed with #13 and #14, and split into
// split-21-a (#13, failed: the culprit) and split-21-b (#14, passed). A day and more ago, train #19 failed with #15
// alone; and a feeder's own run, which skips every job, is no train.
const setUp = () => {
  const cwd = gitRepo();
  const heads = Object.fromEntries([11, 12, 13, 14, 15].map(number => [number, head(cwd, number)]));
  const passed = built(cwd, heads, [11, 12], false);
  const failed = built(cwd, heads, [13, 14], false);
  const culprit = built(cwd, heads, [13], true);
  const cleared = built(cwd, heads, [14], true);
  const old = built(cwd, heads, [15], false);
  git(cwd, 'checkout', '-q', 'main');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-breaks-fixture-'));
  const repo = `repos/${REPO}`;
  write(dir, `${repo}/pulls.json`, []);
  write(dir, `${repo}/issues.json`, []);
  write(dir, `${repo}/commits/HEAD.json`, { sha: 'abc' });
  write(dir, `${repo}/actions/workflows/tests.yml/runs.json`, { total_count: 0, workflow_runs: [] });
  write(dir, 'graphql#PullRequestDetails.json', { data: { repository: {} } });
  const runs = [
    run(106, 'issue-16', heads[11] ?? '', 'skipped', ago(HOUR_MS)),
    run(105, 'split-21-b', cleared, 'success', ago(2 * HOUR_MS), 23),
    run(104, 'split-21-a', culprit, 'failure', ago(2 * HOUR_MS), 22),
    run(103, 'train', failed, 'failure', ago(3 * HOUR_MS), 21),
    run(102, 'train', passed, 'success', ago(4 * HOUR_MS), 20),
    run(101, 'train', old, 'failure', ago(30 * HOUR_MS), 19),
  ];
  // GitHub's list of every run, which tf copies into the checkout; no list of only finished train runs is served.
  write(dir, `${repo}/actions/runs.json`, { total_count: runs.length, workflow_runs: runs });
  return { cwd, dir };
};

/** The counts sit on main's card, so they read beside main's state. */
describe('How often pull requests break trains, on the system tab', () => {
  /**
   * Over the last day, four pull requests rode a train, one was named the culprit, and one train failed. The run from
   * before the day and the feeder's own run don't count. tf reads no list of finished train runs of its own (#2827).
   */
  test('Main shows how many pull requests rode trains, how many were culprits and how many trains failed in the last 24 hours', async () => {
    const { cwd, dir } = setUp();
    const { log } = await proxyRequests();
    const env = startLoop(cwd, { ...process.env, ...proxyEnv(dir, log), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage();
    onTestFinished(() => page.close());
    await page.goto(new URL('/system/', url).href);

    await page.locator('section.main').waitFor({ timeout: WAIT_MS });
    const shown = () =>
      page
        .locator('section.main .breaks [data-kind]')
        .evaluateAll(rows => rows.map(row => [(row as HTMLElement).dataset.kind, row.querySelector('dd')?.textContent]));
    await expect.poll(shown, { timeout: WAIT_MS }).toEqual([
      ['rode', '4'],
      ['culprits', '1'],
      ['failed', '1'],
    ]);
    expect(await page.locator('section.main .breaks .period').textContent()).toBe('last 24h');
    const finishedTrainReads = requestLog(log)
      .map(request => new URL(request.url))
      .filter(read => read.pathname.endsWith('/actions/workflows/train-tests.yml/runs') && read.searchParams.get('status') === 'completed');
    expect(finishedTrainReads).toEqual([]);
  }, 90_000);
});

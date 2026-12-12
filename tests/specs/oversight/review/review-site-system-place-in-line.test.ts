/**
 * A train whose run waits for a runner can't say how long it has left, so the System tab shows its place in line
 * instead: a small badge with its number in the queue, first for the train that has waited longest (#3256).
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
const MINUTE_MS = 60_000;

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

const git = (cwd: string, args: string[]) =>
  execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, encoding: 'utf8' }).trim();

// A pull request's head: one commit on main adding a file of its own.
const head = (cwd: string, number: number) => {
  git(cwd, ['checkout', '-q', '--detach', 'refs/remotes/origin/main']);
  writeFileSync(path.join(cwd, `pr-${number}.txt`), `${number}\n`);
  git(cwd, ['add', '.']);
  git(cwd, ['commit', '-q', '-m', `pull request #${number}`]);
  return git(cwd, ['rev-parse', 'HEAD']);
};

// A train branch: main with one rider merged in.
const trainOf = (cwd: string, branch: string, rider: string) => {
  git(cwd, ['checkout', '-q', '--detach', 'refs/remotes/origin/main']);
  git(cwd, ['merge', '-q', '--no-ff', '-m', `Train: ${rider}`, rider]);
  const sha = git(cwd, ['rev-parse', 'HEAD']);
  git(cwd, ['update-ref', `refs/remotes/origin/${branch}`, sha]);
  return sha;
};

const pull = (number: number, title: string, ref: string, sha: string) => ({
  number,
  node_id: `PR_node${number}`,
  title,
  body: null,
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

const write = (dir: string, file: string, body: unknown) => {
  const at = path.join(dir, 'api.github.com', file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, JSON.stringify(body));
};

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const apiRun = (id: number, branch: string, sha: string, status: string, created: string) => ({
  id,
  status,
  conclusion: null,
  head_sha: sha,
  head_branch: branch,
  display_title: 'Tests',
  html_url: `https://github.com/${REPO}/actions/runs/${id}`,
  created_at: created,
  updated_at: created,
  run_started_at: created,
});

// Three trains, one rider each. split-30-a's run has waited for a runner 10 minutes and train's 5; split-30-b's runs.
const setUp = () => {
  const cwd = gitRepo();
  const riders = { 11: head(cwd, 11), 12: head(cwd, 12), 13: head(cwd, 13) };
  const trains = {
    train: { number: 20, sha: trainOf(cwd, 'train', riders[11]), rider: 11 },
    'split-30-a': { number: 31, sha: trainOf(cwd, 'split-30-a', riders[12]), rider: 12 },
    'split-30-b': { number: 32, sha: trainOf(cwd, 'split-30-b', riders[13]), rider: 13 },
  };
  git(cwd, ['checkout', '-q', 'main']);
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-place-in-line-fixture-'));
  const repo = `repos/${REPO}`;
  const pulls = [
    ...Object.entries(riders).map(([number, sha]) => pull(Number(number), `Rider ${number}`, `issue-${number}`, sha)),
    ...Object.entries(trains).map(([branch, { number, sha }]) => pull(number, `Train ${branch}`, branch, sha)),
  ];
  write(dir, `${repo}/pulls.json`, pulls);
  const details = Object.fromEntries([
    ...Object.keys(riders).map(number => [
      `pr${number}`,
      { number: Number(number), title: `Rider ${number}`, body: '', mergeable: 'MERGEABLE', closingIssuesReferences: { nodes: [] } },
    ]),
    ...Object.entries(trains).map(([branch, { number, rider }]) => [
      `pr${number}`,
      {
        number,
        title: `Train ${branch}`,
        body: `A train.\n\nRiders:\n- #${rider} at ${riders[rider as keyof typeof riders]}`,
        mergeable: 'MERGEABLE',
        closingIssuesReferences: { nodes: [] },
      },
    ]),
  ]);
  write(dir, 'graphql#PullRequestDetails.json', { data: { repository: details } });
  // The system tab reads them from tf's store, which this query fills (#3390).
  write(dir, `${RECORDS_OPERATION}.json`, recordsFromDetails(REPO, pulls, details));
  const runs: [keyof typeof trains, string, number][] = [
    ['train', 'queued', 5],
    ['split-30-a', 'queued', 10],
    ['split-30-b', 'in_progress', 15],
  ];
  for (const [index, [branch, status, minutes]] of runs.entries()) {
    const { sha } = trains[branch];
    write(dir, `${repo}/actions/workflows/train-tests.yml/runs?head_sha=${sha}.json`, {
      total_count: 1,
      workflow_runs: [apiRun(300 + index, branch, sha, status, ago(minutes * MINUTE_MS))],
    });
  }
  return { cwd, dir };
};

/** tf's place-in-line badge: the second small pattern beside the countdown clock (#3256, #2944). */
describe.skip("A waiting train's place in line", () => {
  /**
   * Kevin: "Each train that is waiting for a run can't reliably say how much longer it will take, but it can report
   * its position in the queue." The train that has waited longest is first. A train whose run has a runner has no place.
   */
  test('Each train waiting for a runner shows its place in line, oldest first, and a running train shows none', async () => {
    const { cwd, dir } = setUp();
    const { log } = await proxyRequests();
    const env = startLoop(cwd, { ...process.env, ...proxyEnv(dir, log), GH_TOKEN: 'gho_review' });
    const url = await serve(cwd, env);
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    onTestFinished(() => page.close());
    await page.goto(new URL('/trains/', url).href);

    const placeOf = (branch: string) => page.locator(`section.lane[data-branch="${branch}"] > header .place-in-line`);
    await page.locator('section.lane[data-branch="split-30-a"] > header').filter({ hasText: 'waiting for a runner' }).waitFor({ timeout: WAIT_MS });
    const first = placeOf('split-30-a');
    await first.waitFor({ timeout: WAIT_MS });
    expect(await first.getAttribute('aria-label')).toBe('1st of 2 trains waiting for a runner');
    expect((await first.textContent())?.trim()).toBe('1');
    const second = placeOf('train');
    await second.waitFor({ timeout: WAIT_MS });
    expect(await second.getAttribute('aria-label')).toBe('2nd of 2 trains waiting for a runner');
    expect((await second.textContent())?.trim()).toBe('2');

    await page.locator('section.lane[data-branch="split-30-b"]').waitFor({ timeout: WAIT_MS });
    expect(await placeOf('split-30-b').count()).toBe(0);
  }, 90_000);
});

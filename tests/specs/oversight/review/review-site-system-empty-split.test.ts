/**
 * A split whose pull requests have all moved on leaves the system tab, with no empty "failed" card while tf closes it
 * (#2867). Its culprit pushed a fix, so the split's branch no longer holds it, and it waits for the next train.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { afterAll, beforeAll, expect, onTestFinished, test } from 'vitest';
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

const commit = (cwd: string, file: string, from: string) => {
  git(cwd, 'checkout', '-q', '--detach', from);
  writeFileSync(path.join(cwd, file), `${file}\n`);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', file);
  return git(cwd, 'rev-parse', 'HEAD');
};

const trainBranch = (cwd: string, branch: string, heads: string[]) => {
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  for (const sha of heads) {
    git(cwd, 'merge', '-q', '--no-ff', '-m', `Train: ${sha}`, sha);
  }
  const sha = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'update-ref', `refs/remotes/origin/${branch}`, sha);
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

const run = (sha: string, status: string, conclusion: string | null) => ({
  total_count: 1,
  workflow_runs: [
    {
      id: Number.parseInt(sha.slice(0, 6), 16),
      status,
      conclusion,
      head_sha: sha,
      display_title: 'Tests',
      html_url: `https://github.com/${REPO}/actions/runs/1`,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:10:00Z',
      run_started_at: '2026-12-01T00:00:00Z',
    },
  ],
});

const write = (dir: string, file: string, body: unknown) => {
  const at = path.join(dir, 'api.github.com', file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, JSON.stringify(body));
};

const lanes = (page: Page) => page.locator('section.lane').evaluateAll(found => found.map(each => (each as HTMLElement).dataset.branch));

/**
 * #11 rides train. #16 rode split-19-a alone and failed it; its agent pushed a fix, so its head is no longer on the
 * split's branch. The split's pull request is still open, but the tab shows no lane for it and #16 waits apart.
 */
test.skip('A split none of whose pull requests still ride it shows no lane, and its old culprit waits apart', async () => {
  const cwd = gitRepo();
  const first = commit(cwd, 'pr-11.txt', 'refs/remotes/origin/main');
  const broken = commit(cwd, 'pr-16.txt', 'refs/remotes/origin/main');
  const fixed = commit(cwd, 'pr-16-fix.txt', broken);
  const train = trainBranch(cwd, 'train', [first]);
  const split = trainBranch(cwd, 'split-19-a', [broken]);
  git(cwd, 'checkout', '-q', 'main');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');

  const dir = mkdtempSync(path.join(tmpdir(), 'tf-system-empty-split-'));
  const repo = `repos/${REPO}`;
  const titles: Record<number, string> = { 11: 'Ride the train', 16: 'Fix the tests', 20: 'Train', 21: 'Split of #19, half a' };
  const pulls = [
    pull(11, titles[11] ?? '', 'issue-11', first),
    pull(16, titles[16] ?? '', 'issue-16', fixed),
    pull(20, titles[20] ?? '', 'train', train),
    pull(21, titles[21] ?? '', 'split-19-a', split),
  ];
  write(dir, `${repo}/pulls.json`, pulls);
  const details = Object.fromEntries(
    Object.entries(titles).map(([number, title]) => [
      `pr${number}`,
      {
        number: Number(number),
        title,
        body: number === '20' ? `A train.\n\nRiders:\n- #11 at ${first}` : '',
        mergeable: 'MERGEABLE',
        closingIssuesReferences: { nodes: [] },
      },
    ]),
  );
  write(dir, 'graphql#PullRequestDetails.json', { data: { repository: details } });
  // The system tab reads them from tf's store, which this query fills (#3390).
  write(dir, `${RECORDS_OPERATION}.json`, recordsFromDetails(REPO, pulls, details));
  write(dir, `${repo}/actions/workflows/train-tests.yml/runs?head_sha=${train}.json`, run(train, 'in_progress', null));
  write(dir, `${repo}/actions/workflows/train-tests.yml/runs?head_sha=${split}.json`, run(split, 'completed', 'failure'));

  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(dir, log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(new URL('/trains/', url).href);

  await page.locator('section.lane[data-branch="train"]').waitFor({ timeout: WAIT_MS });
  await page.locator('section.apart li.cell[data-pull="16"]').waitFor({ timeout: WAIT_MS });
  expect(await lanes(page)).toEqual(['train']);
}, 90_000);

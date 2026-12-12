/**
 * The system tab's circles lead with the issue number (#2571). Kevin: "The issue number should be the main thing. The
 * number of the PR doesn't really matter." A circle shows its issue's number, hides the pull request's, and opens the
 * pull request from a small PR button. A pull request with no issue keeps its own number.
 */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type Browser, chromium } from 'playwright-core';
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

const head = (cwd: string, number: number) => {
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  writeFileSync(path.join(cwd, `pr-${number}.txt`), `${number}\n`);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', `pull request #${number}`);
  return git(cwd, 'rev-parse', 'HEAD');
};

const trainBranch = (cwd: string, heads: string[]) => {
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  for (const sha of heads) {
    git(cwd, 'merge', '-q', '--no-ff', '-m', `Train: ${sha}`, sha);
  }
  const sha = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'update-ref', 'refs/remotes/origin/train', sha);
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

// Train #50 carries #31, which fixes issue #30 from branch issue-30, and #32, from a branch with no issue.
const setUp = () => {
  const cwd = gitRepo();
  const heads = { 31: head(cwd, 31), 32: head(cwd, 32) };
  const train = trainBranch(cwd, [heads[31], heads[32]]);
  git(cwd, 'checkout', '-q', 'main');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-system-circle-fixture-'));
  const repo = `repos/${REPO}`;
  const pulls = [pull(31, 'Fix the issue', 'issue-30', heads[31]), pull(32, 'No issue here', 'feature', heads[32]), pull(50, 'Train', 'train', train)];
  write(dir, `${repo}/pulls.json`, pulls);
  const details = Object.fromEntries(
    (
      [
        [31, 'Fix the issue', ''],
        [32, 'No issue here', ''],
        [50, 'Train', `A train.\n\nRiders:\n- #31 at ${heads[31]}\n- #32 at ${heads[32]}`],
      ] as [number, string, string][]
    ).map(([number, title, body]) => [`pr${number}`, { number, title, body, mergeable: 'MERGEABLE', closingIssuesReferences: { nodes: [] } }]),
  );
  write(dir, 'graphql#PullRequestDetails.json', { data: { repository: details } });
  write(dir, `${RECORDS_OPERATION}.json`, recordsFromDetails(REPO, pulls, details));
  write(dir, `${repo}/actions/workflows/train-tests.yml/runs?head_sha=${train}.json`, {
    total_count: 1,
    workflow_runs: [
      {
        id: 1,
        status: 'in_progress',
        conclusion: null,
        head_sha: train,
        display_title: 'Tests',
        html_url: `https://github.com/${REPO}/actions/runs/1`,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-01T00:10:00Z',
        run_started_at: '2026-12-01T00:00:00Z',
      },
    ],
  });
  return { cwd, dir };
};

/**
 * A circle on a train labels itself with its issue's number, not its pull request's, and a PR button opens the pull
 * request. One with no issue keeps its pull request's number.
 */
test.skip('A system tab circle shows its issue number, hides the pull request number and links the pull request with a PR button', async () => {
  const { cwd, dir } = setUp();
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(dir, log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(url);

  await page.locator('nav.pages').getByRole('link', { name: 'trains', exact: true }).click();
  const train = page.locator('section.lane[data-branch="train"]');
  await train.locator('li.cell[data-pull="31"]').waitFor({ timeout: WAIT_MS });

  const paired = train.locator('li.cell[data-pull="31"]');
  expect(await paired.locator('.number').textContent()).toBe('#30');
  expect(await paired.textContent()).not.toContain('#31');
  const button = paired.getByRole('link', { name: 'PR', exact: true });
  expect(await button.getAttribute('href')).toBe(`https://github.com/${REPO}/pull/31`);

  const alone = train.locator('li.cell[data-pull="32"]');
  expect(await alone.locator('.number').textContent()).toBe('#32');
}, 90_000);

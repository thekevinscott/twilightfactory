/**
 * The system tab names the step a train's run is in. #2476 adds a "Spec prose" step to train-tests.yml after the timing
 * budgets, and the tab showed a train in it as "setting up" (#2918).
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

const write = (dir: string, file: string, body: unknown) => {
  const at = path.join(dir, 'api.github.com', file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, JSON.stringify(body));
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

// One train riding #11, whose run is in the step named `step`, after the ones before it passed.
const fixture = (cwd: string, steps: string[], step: string) => {
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  writeFileSync(path.join(cwd, 'pr-11.txt'), '11\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '-q', '-m', 'pull request #11');
  const rider = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  git(cwd, 'merge', '-q', '--no-ff', '-m', `Train: ${rider}`, rider);
  const train = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'update-ref', 'refs/remotes/origin/train', train);
  git(cwd, 'checkout', '-q', 'main');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');

  const id = Number.parseInt(train.slice(0, 6), 16);
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-system-step-'));
  const repo = `repos/${REPO}`;
  const pulls = [pull(11, 'Add the rider', 'issue-11', rider), pull(20, 'Train', 'train', train)];
  write(dir, `${repo}/pulls.json`, pulls);
  const details = {
    pr11: { number: 11, title: 'Add the rider', body: '', mergeable: 'MERGEABLE', closingIssuesReferences: { nodes: [] } },
    pr20: { number: 20, title: 'Train', body: `A train.\n\nRiders:\n- #11 at ${rider}`, mergeable: 'MERGEABLE', closingIssuesReferences: { nodes: [] } },
  };
  write(dir, 'graphql#PullRequestDetails.json', { data: { repository: details } });
  write(dir, `${RECORDS_OPERATION}.json`, recordsFromDetails(REPO, pulls, details));
  write(dir, `${repo}/actions/workflows/train-tests.yml/runs?head_sha=${train}.json`, {
    total_count: 1,
    workflow_runs: [
      {
        id,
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
  const at = steps.indexOf(step);
  write(dir, `${repo}/actions/runs/${id}/jobs.json`, {
    total_count: 1,
    jobs: [
      {
        id: 7,
        name: 'Train tests',
        status: 'in_progress',
        conclusion: null,
        started_at: '2026-12-01T00:01:00Z',
        completed_at: null,
        steps: steps.map((name, index) => ({
          name,
          number: index + 1,
          status: ['completed', 'in_progress', 'queued'][Math.sign(index - at) + 1],
          conclusion: index < at ? 'success' : null,
        })),
      },
    ],
  });
  write(dir, `${repo}/commits/${train}/check-runs.json`, { total_count: 0, check_runs: [] });
  return dir;
};

/**
 * A train in its "Spec prose" step, after the timing budgets, shows "running spec prose" in its lane's header, not
 * "setting up" (#2918).
 */
test.skip('A train whose run is in its spec prose step shows that step, not "setting up"', async () => {
  const cwd = gitRepo();
  const { log } = await proxyRequests();
  const dir = fixture(cwd, ['Set up job', 'Specs', 'Timing budgets', 'Spec prose', 'Complete job'], 'Spec prose');
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(dir, log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(url);

  await page.locator('nav.pages').getByRole('link', { name: 'trains', exact: true }).click();
  const header = page.locator('section.lane[data-branch="train"] header');
  await header.locator('.state', { hasText: 'running spec prose' }).waitFor({ timeout: WAIT_MS });
  expect(await header.textContent()).not.toContain('setting up');
}, 90_000);

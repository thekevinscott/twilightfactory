/**
 * A circle on the trains tab opens a pull request card when pointed at, after T3 Code's (#3381): its title with tf's word
 * for where it stands, its branch into main with the lines it adds and removes, its commit count, each file it touches
 * with that file's own counts, and links to its diff and to the pull request. It reads in one glance what the pull
 * request is, where it goes, how big it is and what it touches, all from the loop's own git and store.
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

// Each commit writes its files whole, a line per entry.
const head = (cwd: string, number: number, commits: Record<string, string[]>[]) => {
  git(cwd, 'checkout', '-q', '--detach', 'refs/remotes/origin/main');
  for (const [index, files] of commits.entries()) {
    for (const [file, lines] of Object.entries(files)) {
      writeFileSync(path.join(cwd, file), lines.map(line => `${line}\n`).join(''));
    }
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-q', '-m', `pull request #${number}, part ${index + 1}`);
  }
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

// Train #50 carries #31 from branch issue-30: two commits that add three lines to a.ts, then take one back and add
// two to b.ts. #32 rides beside it.
const setUp = () => {
  const cwd = gitRepo();
  const heads = {
    31: head(cwd, 31, [{ 'a.ts': ['one', 'two', 'three'] }, { 'a.ts': ['one', 'two'], 'b.ts': ['four', 'five'] }]),
    32: head(cwd, 32, [{ 'c.ts': ['six'] }]),
  };
  const train = trainBranch(cwd, [heads[31], heads[32]]);
  git(cwd, 'checkout', '-q', 'main');
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[review.server]\nport = 0\n');
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-system-pull-card-fixture-'));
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
  // The trains tab reads them from tf's store, which this query fills (#3390).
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
 * Pointing at #31's circle on the testing train shows its card: "Fix the issue", testing, issue-30 → main, +4 −0 over
 * two commits, a.ts +2 and b.ts +2, and links to the pull request's files and to the pull request.
 */
test.skip('Pointing at a circle on a train shows its pull request card with status, branch, size, commits and files', async () => {
  const { cwd, dir } = setUp();
  const { log } = await proxyRequests();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(dir, log), GH_TOKEN: 'gho_review' });
  const url = await serve(cwd, env);
  const page = await browser.newPage();
  onTestFinished(() => page.close());
  await page.goto(url);

  await page.locator('nav.pages').getByRole('link', { name: 'trains', exact: true }).click();
  const circle = page.locator('section.lane[data-branch="train"] li.cell[data-pull="31"]');
  await circle.waitFor({ timeout: WAIT_MS });
  await circle.hover();

  const card = circle.locator('.pull-card');
  await card.waitFor({ state: 'visible', timeout: WAIT_MS });
  expect(await card.locator('.pull-card-title').textContent()).toBe('Fix the issue');
  expect(await card.locator('.pull-card-status').textContent()).toBe('testing');
  expect(await card.locator('.pull-card-route').textContent()).toBe('issue-30 → main');
  expect(await card.locator('.pull-card-size').textContent()).toBe('+4 −0');
  expect(await card.locator('.pull-card-commits').textContent()).toBe('2 commits');
  const files = await card.locator('.pull-card-files li').evaluateAll(rows => rows.map(row => row.textContent));
  expect(files).toEqual(['a.ts+2 −0', 'b.ts+2 −0']);
  expect(await card.getByRole('link', { name: 'View diff', exact: true }).getAttribute('href')).toBe(`https://github.com/${REPO}/pull/31/files`);
  expect(await card.getByRole('link', { name: 'Open pull request', exact: true }).getAttribute('href')).toBe(`https://github.com/${REPO}/pull/31`);
}, 90_000);

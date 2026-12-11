/**
 * `tf throughput` counts flaky train failures beside its other numbers (#3216): a train whose tests failed although
 * every pull request on it later landed on main unchanged. Nothing had to change for its tests to pass again, so the
 * failure was a flake. It counts them per day and per failing test, flakiest first, so the worst specs get fixed first.
 */
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, test } from 'vitest';

const repo = 'thekevinscott/twilightfactory';
const at = `repos/${repo}`;
const DAY = '2026-12-07';
const RENDERS = 'tests/specs/widget.test.ts > It renders the widget';
const SAVES = 'tests/specs/widget.test.ts > It saves the widget';
const LOADS = 'tests/specs/loader.test.ts > It loads';

const gitIn = (cwd: string) => {
  const env = { ...process.env, GIT_AUTHOR_DATE: `${DAY}T09:00:00Z`, GIT_COMMITTER_DATE: `${DAY}T09:00:00Z` };
  return (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
};

// A pull request's branch with one commit of its own; returns its head.
const pullRequest = (cwd: string, branch: string) => {
  const git = gitIn(cwd);
  git('checkout', '-q', '-b', branch, 'main');
  writeFileSync(path.join(cwd, `${branch}.txt`), `${branch}\n`);
  git('add', '.');
  git('commit', '-q', '-m', branch);
  git('checkout', '-q', 'main');
  return git('rev-parse', branch);
};

// A train built from main as tf builds one, merging each pull request's head; returns the train's head.
const train = (cwd: string, branch: string, riders: [number, string][]) => {
  const git = gitIn(cwd);
  git('checkout', '-q', '-B', branch, 'main');
  for (const [number, head] of riders) {
    git('merge', '-q', '--no-ff', '-m', `Train: pull request #${number} from issue-${number}`, head);
  }
  const sha = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  return sha;
};

const land = (cwd: string, branch: string, number: number, riders: [number, string][]) => {
  const git = gitIn(cwd);
  const sha = train(cwd, branch, riders);
  git('merge', '-q', '--no-ff', '-m', `Merge pull request #${number} from thekevinbot/${branch}`, sha);
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
};

const failedRun = (id: number, sha: string, branch: string, minute: number) => ({
  id,
  status: 'completed',
  conclusion: 'failure',
  created_at: `${DAY}T10:${String(minute).padStart(2, '0')}:00Z`,
  head_sha: sha,
  head_branch: branch,
  display_title: 'Train tests',
  html_url: `https://github.com/${repo}/actions/runs/${id}`,
});

// A failed run's one failed job and its log, naming each failing test as vitest's summary does.
const failedJob = (run: number, tests: string[]) => ({
  [`${at}/actions/runs/${run}/jobs.json`]: {
    total_count: 1,
    jobs: [
      {
        id: run * 10,
        name: 'Train tests',
        status: 'completed',
        conclusion: 'failure',
        started_at: `${DAY}T10:00:00Z`,
        completed_at: `${DAY}T10:10:00Z`,
        steps: [
          { name: 'Set up job', status: 'completed', conclusion: 'success', number: 1 },
          { name: 'Run tests', status: 'completed', conclusion: 'failure', number: 2 },
        ],
      },
    ],
  },
  [`${at}/actions/jobs/${run * 10}/logs.json`]: ['##[group]Run tests', ...tests.flatMap(name => [`FAIL  ${name}`, 'AssertionError: expected 1 to be 2'])].join(
    '\n',
  ),
});

/**
 * Three trains failed on one day. The first, of #5 and #6, failed two tests, and the second, of #5 alone, failed one of
 * them again. Both pull requests then landed on a later train with the same heads, so those two failures were flakes.
 * The third, of #7, failed a test, and #7 landed only after a new commit fixed it, so that failure was real.
 */
const flakyRepo = () => {
  const cwd = gitRepo(repo);
  const git = gitIn(cwd);
  const five = pullRequest(cwd, 'issue-5');
  const six = pullRequest(cwd, 'issue-6');
  const seven = pullRequest(cwd, 'issue-7');
  const both = train(cwd, 'train', [
    [5, five],
    [6, six],
  ]);
  const alone = train(cwd, 'split-40-a', [[5, five]]);
  const broken = train(cwd, 'culprit-7', [[7, seven]]);
  git('checkout', '-q', 'issue-7');
  writeFileSync(path.join(cwd, 'issue-7.txt'), 'fixed\n');
  git('commit', '-q', '-am', 'fix');
  const fixed = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  land(cwd, 'train-2', 41, [
    [5, five],
    [6, six],
    [7, fixed],
  ]);

  const files: Record<string, unknown> = {
    [`${at}/actions/workflows/train-tests.yml/runs.json`]: {
      total_count: 3,
      workflow_runs: [failedRun(103, broken, 'culprit-7', 30), failedRun(102, alone, 'split-40-a', 20), failedRun(101, both, 'train', 10)],
    },
    ...failedJob(101, [RENDERS, SAVES]),
    ...failedJob(102, [RENDERS]),
    ...failedJob(103, [LOADS]),
  };
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-flakes-fixture-'));
  for (const [file, body] of Object.entries(files)) {
    const target = path.join(dir, 'api.github.com', file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(body));
  }
  return { cwd, env: { ...process.env, ...proxyEnv(dir), GH_TOKEN: 'gho_flakes' } };
};

const throughput = async (cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) =>
  (await promisify(execFile)(cli[0], [...cli.slice(1), 'throughput', '--since', DAY, ...args], { cwd, env, encoding: 'utf8' })).stdout;

/** Flaky train failures in `tf throughput`, per day and per failing test (#3216). */
describe('tf throughput counts flaky train failures', () => {
  /**
   * Two failed train runs had every pull request land unchanged, so the day has two flakes. The test that failed in both
   * comes first, and the test that failed before a real fix counts nowhere.
   */
  test('It counts trains that failed with no change to their pull requests, per day and per failing test, flakiest first', async () => {
    const { cwd, env } = flakyRepo();

    const report = JSON.parse(await throughput(cwd, env, '--json'));

    expect(report.flakes).toEqual({
      days: [{ day: DAY, failures: 2 }],
      tests: [
        { test: RENDERS, failures: 2 },
        { test: SAVES, failures: 1 },
      ],
    });
  }, 60_000);

  /** Without `--json`, the flaky tests print under the day table, one row each, with how many times each failed. */
  test('It prints each flaky test with its failures', async () => {
    const { cwd, env } = flakyRepo();

    const printed = await throughput(cwd, env);

    expect(printed).toMatch(new RegExp(`^${RENDERS}\\s+2$`, 'm'));
    expect(printed).toMatch(new RegExp(`^${SAVES}\\s+1$`, 'm'));
    expect(printed).not.toContain(LOADS);
  }, 60_000);
});

/**
 * `tf throughput` is read from the merges on `main` alone, so it needs no stored state and no GitHub (#1646). The
 * exception is when each issue opened, which it reads from the copy of the issues tf's loop keeps on disk (#3210).
 */
import { execFile, execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const merged = (cwd: string, branch: string, pullRequest: number, lines: number, at: string) => {
  const env = { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, env, stdio: 'ignore' });
  git('checkout', '-q', '-b', branch);
  writeFileSync(path.join(cwd, `${branch}.txt`), Array.from({ length: lines }, (_, line) => `${line}\n`).join(''));
  git('add', '.');
  git('commit', '-q', '-m', branch);
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', `Merge pull request #${pullRequest} from thekevinscott/${branch}`, branch);
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
};

const throughputIn = async (cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) =>
  (await promisify(execFile)(cli[0], [...cli.slice(1), 'throughput', ...args], { cwd, env, encoding: 'utf8' })).stdout;

const throughput = (cwd: string, ...args: string[]) => throughputIn(cwd, process.env, ...args);

/**
 * Per day: merges, distinct issues, lines changed and the median gap between merges. A merge from a branch that isn't `issue-<N>`
 * counts with no issue. With no trains, the day's train counts are zero and it has no pass rate (#3212).
 */
test.skip('tf throughput counts merges, issues, lines and the gap between merges on main per day', async () => {
  const cwd = gitRepo();
  merged(cwd, 'issue-5', 7, 10, '2026-12-07T10:00:00Z');
  merged(cwd, 'agent-tests-speed', 8, 4, '2026-12-07T11:30:00Z');
  merged(cwd, 'issue-6', 9, 1, '2026-12-08T09:30:00Z');

  const report = JSON.parse(await throughput(cwd, '--since', '2026-12-07', '--json'));

  expect(report.days).toEqual([
    {
      day: '2026-12-07',
      merges: 2,
      issues: 1,
      lines: 14,
      medianGapMinutes: 90,
      medianLeadMinutes: null,
      medianWaitMinutes: 0,
      trains: 0,
      failed: 0,
      splits: 0,
      passRate: null,
    },
    {
      day: '2026-12-08',
      merges: 1,
      issues: 1,
      lines: 1,
      medianGapMinutes: 1320,
      medianLeadMinutes: null,
      medianWaitMinutes: 0,
      trains: 0,
      failed: 0,
      splits: 0,
      passRate: null,
    },
  ]);
  expect(report.merges.map(({ pullRequest, issue }: { pullRequest: number; issue?: number }) => [pullRequest, issue])).toEqual([
    [7, 5],
    [8, null],
    [9, 6],
  ]);
});

/**
 * Kevin wants the time from an issue being opened to its merge on main (#3210). Each merge from an issue's branch carries
 * it, and each day the median of them, from the opening time in the loop's copy of the issues (#2693), which the
 * command asks the running loop for (#1474). The fixture's
 * issue #2 opened on 2026-01-01, so its merge two days later took 48 hours; a merge with no issue has no time.
 */
test.skip('tf throughput times each issue from its opening to its merge on main', async () => {
  const cwd = gitRepo();
  merged(cwd, 'issue-2', 7, 1, '2026-01-03T00:00:00Z');
  merged(cwd, 'agent-tests-speed', 8, 1, '2026-01-03T01:00:00Z');
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('issues-history'), GH_TOKEN: 'gho_throughput' });

  await expect
    .poll(async () => JSON.parse(await throughputIn(cwd, env, '--since', '2026-01-03', '--json')), { timeout: 20_000, interval: 500 })
    .toMatchObject({
      days: [{ day: '2026-01-03', medianLeadMinutes: 2880 }],
      merges: [
        { pullRequest: 7, issue: 2, leadMinutes: 2880 },
        { pullRequest: 8, issue: null, leadMinutes: null },
      ],
    });
  expect(await throughputIn(cwd, env, '--since', '2026-01-03')).toMatch(/^2026-01-03\s+2\s+1\s+2\s+1h00m\s+0\s+0\s+0\s+-\s+48h00m\b/m);
}, 40_000);

/** Without `--json`, each day prints as one aligned row, with the gap in minutes. */
test.skip('tf throughput prints a row per day', async () => {
  const cwd = gitRepo();
  merged(cwd, 'issue-5', 7, 10, '2026-12-07T10:00:00Z');
  merged(cwd, 'issue-6', 8, 2, '2026-12-07T10:30:00Z');

  expect(await throughput(cwd, '--since', '2026-12-07')).toMatch(/^2026-12-07\s+2\s+2\s+12\s+30m\b/m);
});

/**
 * Under trains, main's first-parent merges are trains, so throughput counts each pull request a train lands instead of
 * the train (#1937).
 */
test.skip('tf throughput counts each pull request a train lands as one merge', async () => {
  const cwd = gitRepo();
  const at = '2026-12-07T10:00:00Z';
  const env = { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, env, stdio: 'ignore' });
  for (const branch of ['issue-5', 'issue-6']) {
    git('checkout', '-q', '-b', branch, 'main');
    writeFileSync(path.join(cwd, `${branch}.txt`), 'line\n');
    git('add', '.');
    git('commit', '-q', '-m', branch);
  }
  git('checkout', '-q', '-b', 'train', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Train: pull request #7 from issue-5', 'issue-5');
  git('merge', '-q', '--no-ff', '-m', 'Train: pull request #8 from issue-6', 'issue-6');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Merge pull request #9 from thekevinbot/train', 'train');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');

  const report = JSON.parse(await throughput(cwd, '--since', '2026-12-07', '--json'));

  expect(report.days).toMatchObject([{ day: '2026-12-07', merges: 2, issues: 2, lines: 2 }]);
  expect(report.merges.map(({ pullRequest, issue }: { pullRequest: number; issue?: number }) => [pullRequest, issue])).toEqual([
    [7, 5],
    [8, 6],
  ]);
});

/**
 * Every kind of train lands its pull requests the same way: another regular train (`train-2`), a failed train's half
 * (`split-<PR>-a`), a fork (`fork-<N>`) and the old `train-fix-<N>`. The last three merge with `Fix train:` and no branch.
 * Throughput counts each pull request on them, not the train (#2723).
 */
test.skip('tf throughput counts the pull requests every kind of train lands', async () => {
  const cwd = gitRepo();
  const at = '2026-12-07T10:00:00Z';
  const env = { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, env, stdio: 'ignore' });
  const trains: [string, string, number, string][] = [
    ['train-2', 'Train: pull request #7 from issue-5', 20, 'issue-5'],
    ['split-40-a', 'Fix train: pull request #8', 21, 'issue-6'],
    ['fork-41', 'Fix train: pull request #9', 22, 'issue-7'],
    ['train-fix-42', 'Fix train: pull request #10', 23, 'issue-8'],
  ];
  for (const [train, message, pullRequest, branch] of trains) {
    git('checkout', '-q', '-b', branch, 'main');
    writeFileSync(path.join(cwd, `${branch}.txt`), 'line\n');
    git('add', '.');
    git('commit', '-q', '-m', branch);
    git('checkout', '-q', '-b', train, 'main');
    git('merge', '-q', '--no-ff', '-m', message, branch);
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', `Merge pull request #${pullRequest} from thekevinbot/${train}`, train);
  }
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');

  const report = JSON.parse(await throughput(cwd, '--since', '2026-12-07', '--json'));

  expect(report.days).toMatchObject([{ day: '2026-12-07', merges: 4, lines: 4 }]);
  expect(report.merges.map(({ pullRequest }: { pullRequest: number }) => pullRequest)).toEqual([7, 8, 9, 10]);
});

/**
 * A fix train merges each pull request with `Fix train:` and its branch, as a regular train does with `Train:`, so
 * throughput counts the issue of a pull request a fix train lands (#2727).
 */
test.skip('tf throughput counts the issue of a pull request a fix train lands', async () => {
  const cwd = gitRepo();
  const at = '2026-12-07T10:00:00Z';
  const env = { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, env, stdio: 'ignore' });
  git('checkout', '-q', '-b', 'issue-5', 'main');
  writeFileSync(path.join(cwd, 'issue-5.txt'), 'line\n');
  git('add', '.');
  git('commit', '-q', '-m', 'issue-5');
  git('checkout', '-q', '-b', 'train-fix-42', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Fix train: pull request #7 from issue-5', 'issue-5');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Merge pull request #43 from thekevinbot/train-fix-42', 'train-fix-42');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');

  const report = JSON.parse(await throughput(cwd, '--since', '2026-12-07', '--json'));

  expect(report.days).toMatchObject([{ day: '2026-12-07', merges: 1, issues: 1, lines: 1 }]);
  expect(report.merges.map(({ pullRequest, issue }: { pullRequest: number; issue?: number }) => [pullRequest, issue])).toEqual([[7, 5]]);
});

/**
 * Each pull request a train lands waited from its last push to that train. Throughput reads the push as the time of
 * the pull request's head commit, and reports the wait per merge and its median per day (#3217).
 */
test.skip('tf throughput tracks how long each pull request waited for the train that landed it', async () => {
  const cwd = gitRepo();
  const git = (at: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], {
      cwd,
      env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
      stdio: 'ignore',
    });
  for (const [branch, at] of [
    ['issue-5', '2026-12-07T08:00:00Z'],
    ['issue-6', '2026-12-07T09:30:00Z'],
  ] as const) {
    git(at, 'checkout', '-q', '-b', branch, 'main');
    writeFileSync(path.join(cwd, `${branch}.txt`), 'line\n');
    git(at, 'add', '.');
    git(at, 'commit', '-q', '-m', branch);
  }
  const landed = '2026-12-07T10:00:00Z';
  git(landed, 'checkout', '-q', '-b', 'train', 'main');
  git(landed, 'merge', '-q', '--no-ff', '-m', 'Train: pull request #7 from issue-5', 'issue-5');
  git(landed, 'merge', '-q', '--no-ff', '-m', 'Train: pull request #8 from issue-6', 'issue-6');
  git(landed, 'checkout', '-q', 'main');
  git(landed, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #9 from thekevinbot/train', 'train');
  git(landed, 'update-ref', 'refs/remotes/origin/main', 'HEAD');

  const report = JSON.parse(await throughput(cwd, '--since', '2026-12-07', '--json'));

  expect(report.merges.map(({ pullRequest, waitMinutes }: { pullRequest: number; waitMinutes: number }) => [pullRequest, waitMinutes])).toEqual([
    [7, 120],
    [8, 30],
  ]);
  expect(report.days).toMatchObject([{ day: '2026-12-07', medianWaitMinutes: 75 }]);
  expect(await throughput(cwd, '--since', '2026-12-07')).toMatch(/^day\s+merges\s+issues\s+lines\s+gap\s+trains\s+failed\s+splits\s+pass\s+lead\s+wait\b/m);
  expect(await throughput(cwd, '--since', '2026-12-07')).toMatch(/^2026-12-07\s+2\s+2\s+2\s+0m\s+1\s+0\s+0\s+100%\s+-\s+1h15m\b/m);
});

/**
 * Days run midnight to midnight in the machine's own time zone, not UTC: a merge at 9pm in New York on the 10th
 * belongs to the 10th, though it is already the 11th in UTC, and `--since` names a local day (#3206).
 */
test.skip('tf throughput groups merges by day in the local time zone', async () => {
  const cwd = gitRepo();
  merged(cwd, 'issue-5', 7, 1, '2026-12-10T02:00:00-05:00');
  merged(cwd, 'issue-6', 8, 1, '2026-12-10T21:00:00-05:00');
  merged(cwd, 'issue-7', 9, 1, '2026-12-11T09:00:00-05:00');

  const env = { ...process.env, TZ: 'America/New_York' };
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'throughput', '--since', '2026-12-10', '--json'], { cwd, encoding: 'utf8', env });

  expect(JSON.parse(stdout).days.map(({ day, merges }: { day: string; merges: number }) => [day, merges])).toEqual([
    ['2026-12-10', 2],
    ['2026-12-11', 1],
  ]);
});

/**
 * Older fix trains merged each pull request as `Fix train: pull request #N`, with no branch in the subject. Throughput
 * still counts its issue: from the `issue-<N>` branch that points at the merged commit, or, once that branch is gone, from
 * a merge on it into `issue-<N>`, read from git alone (#3208).
 */
test.skip('tf throughput counts the issue of a rider whose subject names no branch', async () => {
  const cwd = gitRepo();
  const at = '2026-12-07T10:00:00Z';
  const env = { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, env, stdio: 'ignore' });
  for (const branch of ['issue-5', 'issue-6']) {
    git('checkout', '-q', '-b', branch, 'main');
    writeFileSync(path.join(cwd, `${branch}.txt`), 'line\n');
    git('add', '.');
    git('commit', '-q', '-m', branch);
  }
  git('checkout', '-q', 'main');
  writeFileSync(path.join(cwd, 'main.txt'), 'line\n');
  git('add', '.');
  git('commit', '-q', '-m', 'main moves');
  git('checkout', '-q', 'issue-6');
  git('merge', '-q', '--no-ff', '-m', 'Merge origin/main into issue-6', 'main');
  git('checkout', '-q', '-b', 'train-fix-42', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Fix train: pull request #7', 'issue-5');
  git('merge', '-q', '--no-ff', '-m', 'Fix train: pull request #8', 'issue-6');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Merge pull request #43 from thekevinbot/train-fix-42', 'train-fix-42');
  git('branch', '-q', '-D', 'issue-6');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');

  const report = JSON.parse(await throughput(cwd, '--since', '2026-12-07', '--json'));

  expect(report.days).toMatchObject([{ day: '2026-12-07', merges: 2, issues: 2 }]);
  expect(report.merges.map(({ pullRequest, issue }: { pullRequest: number; issue?: number }) => [pullRequest, issue])).toEqual([
    [7, 5],
    [8, 6],
  ]);
});

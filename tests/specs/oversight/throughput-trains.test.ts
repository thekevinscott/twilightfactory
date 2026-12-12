/**
 * `tf throughput` tracks trains over time (#3212): the trains that landed on main, the trains that failed, and the fix
 * trains each failure split into, with how many pull requests each carried. Like the merges it counts, it reads them
 * from main alone (#1646): a split's branch, `split-<PR>-a`, names the train that failed.
 */
import { execFile, execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const throughput = async (cwd: string, ...args: string[]) =>
  (await promisify(execFile)(cli[0], [...cli.slice(1), 'throughput', ...args], { cwd, encoding: 'utf8' })).stdout;

// A train `branch` that merges each issue's branch, as tf builds one, and lands on main as pull request `pullRequest` at `at`.
const landed = (cwd: string, branch: string, pullRequest: number, riders: [number, number][], at: string) => {
  const env = { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, env, stdio: 'ignore' });
  const prefix = branch.startsWith('split-') ? 'Fix train' : 'Train';
  for (const [, issue] of riders) {
    git('checkout', '-q', '-b', `issue-${issue}`, 'main');
    writeFileSync(path.join(cwd, `issue-${issue}.txt`), 'line\n');
    git('add', '.');
    git('commit', '-q', '-m', `issue-${issue}`);
  }
  git('checkout', '-q', '-b', branch, 'main');
  for (const [rider, issue] of riders) {
    git('merge', '-q', '--no-ff', '-m', `${prefix}: pull request #${rider} from issue-${issue}`, `issue-${issue}`);
  }
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', `Merge pull request #${pullRequest} from thekevinbot/${branch}`, branch);
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
};

/**
 * A train of two lands. Train #30 fails and splits: its half `a` lands, its half `b` fails again and splits, and that
 * half's `ba` lands. Throughput counts three trains landed and two failed, the first split into `a` and `b` and the
 * second into `ba`, each with the pull requests it carried. Three of the five trains passed: a pass rate of 0.6.
 */
test.skip('tf throughput counts the trains that landed, the trains that failed and the fix trains each split into', async () => {
  const cwd = gitRepo();
  landed(
    cwd,
    'train',
    20,
    [
      [7, 5],
      [8, 6],
    ],
    '2026-12-07T10:00:00Z',
  );
  landed(cwd, 'split-30-a', 31, [[9, 7]], '2026-12-07T11:00:00Z');
  landed(cwd, 'split-30-ba', 33, [[10, 8]], '2026-12-07T12:00:00Z');

  const report = JSON.parse(await throughput(cwd, '--since', '2026-12-07', '--json'));

  expect(report.days).toMatchObject([{ day: '2026-12-07', merges: 4, trains: 3, failed: 2, splits: 3, passRate: 0.6 }]);
  expect(report.trains).toEqual([
    { at: '2026-12-07T10:00:00.000Z', branch: 'train', pullRequest: 20, pullRequests: 2 },
    { at: '2026-12-07T11:00:00.000Z', branch: 'split-30-a', pullRequest: 31, pullRequests: 1 },
    { at: '2026-12-07T12:00:00.000Z', branch: 'split-30-ba', pullRequest: 33, pullRequests: 1 },
  ]);
  expect(report.failures).toEqual([
    {
      at: '2026-12-07T11:00:00.000Z',
      train: '#30',
      splits: [
        { branch: 'split-30-a', pullRequests: 1, landed: true },
        { branch: 'split-30-b', pullRequests: 1, landed: false },
      ],
    },
    { at: '2026-12-07T12:00:00.000Z', train: 'split-30-b', splits: [{ branch: 'split-30-ba', pullRequests: 1, landed: true }] },
  ]);
});

/** Without `--json`, each day's row shows the trains that landed, failed and split after the merges' columns. */
test.skip('tf throughput prints the trains in each day row', async () => {
  const cwd = gitRepo();
  landed(cwd, 'split-30-a', 31, [[9, 7]], '2026-12-07T11:00:00Z');

  expect(await throughput(cwd, '--since', '2026-12-07')).toMatch(/^day\s+merges\s+issues\s+lines\s+gap\s+trains\s+failed\s+splits\b/m);
  expect(await throughput(cwd, '--since', '2026-12-07')).toMatch(/^2026-12-07\s+1\s+1\s+1\s+\S+\s+1\s+1\s+1\b/m);
});

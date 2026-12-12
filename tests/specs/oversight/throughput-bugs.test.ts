/**
 * `tf throughput` counts bugs per day: how many were filed and how many landed a fix (#3211). A bug is an issue labeled
 * `bug`; tf's own issues for a failing `main`, labeled `red`, count apart. Filed is read from tf's local copy of the
 * issues, by when each was opened. Fixed is a merge on main from a bug's `issue-<N>` branch, on the day it landed.
 * The copy is the loop's to read (#1474), so the command asks the loop for it.
 */
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const merged = (cwd: string, branch: string, pullRequest: number, at: string) => {
  const env = { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=tf', '-c', 'user.email=tf@example.com', ...args], { cwd, env, stdio: 'ignore' });
  git('checkout', '-q', '-b', branch);
  writeFileSync(path.join(cwd, `${branch}.txt`), 'line\n');
  git('add', '.');
  git('commit', '-q', '-m', branch);
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', `Merge pull request #${pullRequest} from thekevinbot/${branch}`, branch);
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
};

// An issue in tf's local copy, as the loop writes it from GitHub (#2659).
const filed = (cwd: string, number: number, labels: string[], createdAt: string) => {
  const dir = path.join(cwd, '.twilightfactory/issues');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${number}.json`), JSON.stringify({ number, title: `Issue ${number}`, state: 'open', labels, createdAt, comments: [] }));
};

const throughput = async (cwd: string, env: Record<string, string | undefined>, ...args: string[]) =>
  (await promisify(execFile)(cli[0], [...cli.slice(1), 'throughput', ...args], { cwd, env, encoding: 'utf8' })).stdout;

/**
 * Bugs #23 and #25 and red #26 land fixes, and bugs #25 and #31 and red #26 are filed in the week. #23 was filed before
 * it, so it counts only as fixed. #32 has no bug label and counts as neither. The fixture's own issues are years older.
 */
test.skip('tf throughput counts bugs and red issues filed and fixed per day, apart', async () => {
  const cwd = gitRepo();
  filed(cwd, 23, ['bug'], '2030-12-01T08:00:00Z');
  filed(cwd, 25, ['bug'], '2030-12-07T08:00:00Z');
  filed(cwd, 26, ['red', 'claim'], '2030-12-07T09:00:00Z');
  filed(cwd, 31, ['bug'], '2030-12-08T08:00:00Z');
  filed(cwd, 32, [], '2030-12-07T08:00:00Z');
  merged(cwd, 'issue-23', 10, '2030-12-07T10:00:00Z');
  merged(cwd, 'issue-25', 7, '2030-12-07T11:00:00Z');
  merged(cwd, 'issue-26', 8, '2030-12-08T10:00:00Z');
  merged(cwd, 'issue-32', 9, '2030-12-08T11:00:00Z');

  const env = startLoop(cwd, { ...process.env, ...proxyEnv('issues-history'), GH_TOKEN: 'gho_throughput_bugs' });

  const bugs = async () => JSON.parse(await throughput(cwd, env, '--since', '2030-12-07', '--json')).bugs;

  await expect.poll(bugs, { timeout: 30_000, interval: 500 }).toEqual([
    { day: '2030-12-07', bugsFiled: 1, bugsFixed: 2, redFiled: 1, redFixed: 0 },
    { day: '2030-12-08', bugsFiled: 1, bugsFixed: 0, redFiled: 0, redFixed: 1 },
  ]);
  expect(await throughput(cwd, env, '--since', '2030-12-07')).toMatch(/^2030-12-08\s+1\s+0\s+0\s+1$/m);
}, 60_000);

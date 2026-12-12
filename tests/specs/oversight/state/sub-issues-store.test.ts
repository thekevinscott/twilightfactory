/** An epic's sub-issues in `tf state` come from tf's local copy of GitHub, not from GitHub's sub-issue list (#3399). */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

interface Row {
  number: number;
  title: string;
  status: string;
  subIssues?: Row[];
}

/**
 * Epic #120 has #121 and #122 open and #123 closed as not planned. The fixture answers no sub-issue list, so tf finds
 * them only in the copy it keeps from its issue reads and sub-issue events, and still shows each under its epic.
 */
test.skip('It lists an epic’s sub-issues from the local store, without reading them from GitHub', async () => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv('state/sub-issues-store'), GH_TOKEN: 'gho_sub_issues_store' });
  const subIssues = async () => {
    const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
    const epic = (JSON.parse(stdout).issues as Row[]).find(({ number }) => number === 120);
    return (epic?.subIssues ?? []).map(({ number, title, status }) => ({ number, title, status }));
  };
  await expect.poll(subIssues, { timeout: 30_000, interval: 1000 }).toEqual([
    { number: 121, title: 'First child task', status: 'UNCLAIMED' },
    { number: 122, title: 'Second child task', status: 'UNCLAIMED' },
    { number: 123, title: 'Dropped child task', status: 'CLOSED' },
  ]);
}, 60_000);

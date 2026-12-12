/**
 * The open issues the pane lists, as `tf state --json` gives them from tf's loop (#1158). Read through the loop rather than
 * the list's own code (#2370).
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test, vi } from 'vitest';

interface Row {
  number: number;
  state: string;
  progress?: { done: number; total: number };
  subIssues?: Row[];
}

// The loop fills its local copy of the issues once it starts, so a read waits, up to 30s, for `done` (#3399). Past
// that, the last read goes to the assertions.
const settled = <T>(load: () => Promise<T>, done: (value: T) => boolean): Promise<T> =>
  vi
    .waitFor(
      async () => {
        const value = await load();
        if (!done(value)) {
          throw new Error('the loop has not filled its copy yet');
        }
        return value;
      },
      { timeout: 30_000, interval: 500 },
    )
    .catch(load);

// An epic's sub-issues come from that copy.
const filled = (issues: Row[]) => issues.every(({ progress, subIssues = [] }) => !progress || subIssues.length === progress.total);

const listed = async (fixture: string) => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture), GH_TOKEN: 'gho_pane_issues' });
  const read = async () => {
    const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
    return JSON.parse(stdout).issues as Row[];
  };
  return settled(read, filled);
};

/**
 * The fixture lists pull request #9, iceboxed #8 and #7, sub-issue #6, epic #5 and #4, #3 and #1. Pull requests come back
 * from the issues endpoint too, and are left out. Iceboxed issues are parked on purpose, so the pane hides them, whether the
 * label comes as an object or a bare name. A sub-issue shows only under its epic.
 */
test.skip('The pane lists every open issue, leaving out pull requests, iceboxed issues and sub-issues', async () => {
  expect((await listed('pane-issues/list')).map(({ number }) => number)).toEqual([5, 4, 3, 1]);
}, 60_000);

/** An epic shows its sub-issues beneath it with a done count, and they don't appear a second time at the top level. */
test.skip('The pane nests sub-issues under their epic, with its progress', async () => {
  const epic = (await listed('pane-issues/list')).find(({ number }) => number === 5);
  expect(epic?.progress).toEqual({ done: 1, total: 2 });
  expect(epic?.subIssues?.map(({ number, state }) => ({ number, state }))).toEqual([
    { number: 6, state: 'open' },
    { number: 10, state: 'closed' },
  ]);
}, 60_000);

/** An empty repo gives an empty list rather than an error. */
test.skip('The pane lists nothing when the repo has no issues', async () => {
  expect(await listed('pane-issues/empty')).toEqual([]);
}, 60_000);

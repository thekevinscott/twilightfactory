/**
 * The iceboxed issues tf's loop hands the review site's issue board, beside the open issues the pane lists (#2689).
 * The pane leaves them out, so the board reads them from their own list in `tf state --json`, from the same issue
 * list the loop already reads.
 */
import { execFile } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

interface Row {
  number: number;
  iceboxed?: boolean;
  progress?: { done: number; total: number };
  subIssues?: Row[];
}

interface State {
  issues: Row[];
  iceboxed?: Row[];
}

// The loop fills its local copy of the issues once it starts, so a read waits, up to 30s, for `done` (#3399).
const settled = async <T>(load: () => Promise<T>, done: (value: T) => boolean, until = Date.now() + 30_000): Promise<T> => {
  const value = await load();
  if (done(value) || Date.now() > until) {
    return value;
  }
  await sleep(500);
  return settled(load, done, until);
};

// An epic's sub-issues come from that copy.
const filled = ({ issues }: State) => issues.every(({ progress, subIssues = [] }) => !progress || subIssues.length === progress.total);

const read = async (fixture: string) => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture), GH_TOKEN: 'gho_pane_icebox' });
  const once = async () => {
    const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
    return JSON.parse(stdout) as State;
  };
  return settled(once, filled);
};

/**
 * The fixture ices #8 and #7, and #6, a sub-issue of epic #5. The two iced at the top level come in their own list,
 * newest first, while the pane's list stays as it was. The iced sub-issue stays under its epic, marked, so the board can
 * group it there.
 */
test('The loop lists iceboxed issues apart from the pane, and marks an iced sub-issue under its epic', async () => {
  const state = await read('pane-issues/icebox');
  expect(state.issues.map(({ number }) => number)).toEqual([5, 4, 3, 1]);
  expect(state.iceboxed?.map(({ number, iceboxed }) => ({ number, iceboxed }))).toEqual([
    { number: 8, iceboxed: true },
    { number: 7, iceboxed: true },
  ]);
  const epic = state.issues.find(({ number }) => number === 5);
  expect(epic?.subIssues?.map(({ number, iceboxed }) => ({ number, iceboxed }))).toEqual([
    { number: 6, iceboxed: true },
    { number: 10, iceboxed: undefined },
  ]);
}, 60_000);

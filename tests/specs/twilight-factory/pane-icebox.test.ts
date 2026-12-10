/**
 * The iceboxed issues tf's loop hands the review site's issue board, beside the open issues the pane lists (#2689).
 * The pane leaves them out, so the board reads them from their own list in `tf state --json`, from the same issue
 * list the loop already reads.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

interface Row {
  number: number;
  iceboxed?: boolean;
  subIssues?: Row[];
}

const read = async (fixture: string) => {
  const cwd = gitRepo();
  const env = startLoop(cwd, { ...process.env, ...proxyEnv(fixture), GH_TOKEN: 'gho_pane_icebox' });
  const { stdout } = await promisify(execFile)(cli[0], [...cli.slice(1), 'state', '--json'], { cwd, env, encoding: 'utf8' });
  return JSON.parse(stdout) as { issues: Row[]; iceboxed?: Row[] };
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

/** The status row's progress for a running tests run: elapsed time against how long the last green run took (#1023). */
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

const RUNS = 'api.github.com/repos/thekevinscott/twilightfactory/actions/workflows/tests.yml/runs';

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

const run = (id: number, status: string, conclusion: string | null, started: string, updated: string) => ({
  id,
  status,
  conclusion,
  created_at: started,
  run_started_at: started,
  updated_at: updated,
  head_sha: 'aaa',
  display_title: 'Tests (plain)',
  html_url: `https://github.com/thekevinscott/twilightfactory/actions/runs/${id}`,
});

// pr-pane/recent, with a run in progress for `elapsed` seconds over a green run that took 3:20.
const fixture = (elapsed: number) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-tests-progress-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/pr-pane/recent', import.meta.url)), dir, { recursive: true });
  rmSync(path.join(dir, `${RUNS}.json`));
  const runs = [run(8, 'in_progress', null, ago(elapsed), ago(elapsed)), run(7, 'completed', 'success', ago(3600), ago(3600 - 200))];
  writeFileSync(path.join(dir, `${RUNS}.json`), JSON.stringify({ total_count: runs.length, workflow_runs: runs }));
  return dir;
};

const statusRow = async (terminal: TerminalFactory, elapsed: number) =>
  (await startTf(terminal, { fixture: fixture(elapsed), env: { GH_TOKEN: 'gho_progress' }, cols: 120 })).term;

/** At 1:10 of a run whose last green one took 3:20, the row shows both, so Kevin can tell how far along it is. */
test.skip("It shows a running tests run's elapsed time against the last green run's duration", async ({ terminal }) =>
  waitForStatus(await statusRow(terminal, 70), /tests running \(plain\) · 1:\d\d \/ ~3:20/));

/** Once a run passes the last green run's time, the estimate is meaningless, so only the elapsed time shows. */
test.skip("It shows the elapsed time alone once a running tests run passes the last green run's duration", async ({ terminal }) => {
  const term = await waitForStatus(await statusRow(terminal, 600), /tests running \(plain\) · 10:\d\d/);
  await expectTerminal(term.getByText('~3:20')).notToBeVisible();
});

/** The main machine reruns when its inputs change, not only on its refresh timer (#448). */
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

const RUNS = 'api.github.com/repos/thekevinscott/twilightfactory/actions/workflows/tests.yml/runs.json';

// pr-pane/many: a run in progress on main.
const fixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-input-change-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/pr-pane/many', import.meta.url)), dir, { recursive: true });
  return dir;
};

// The proxy reads fixtures on each request, so rewriting the runs is the run on main passing.
const finish = (dir: string) => {
  const run = {
    id: 7,
    status: 'completed',
    conclusion: 'success',
    created_at: new Date().toISOString(),
    head_sha: 'aaa',
    display_title: 'Tests (plain)',
    html_url: 'https://github.com/thekevinscott/twilightfactory/actions/runs/7',
  };
  writeFileSync(path.join(dir, RUNS), JSON.stringify({ total_count: 1, workflow_runs: [run] }));
};

/** The refresh stays at its default of a minute, past the test timeout, so only main's input listener can rerun it (#448). The proxy reads fixtures on each request, so rewriting the runs file is the run finishing. */
test.skip('The main machine reruns as soon as a run on main finishes, not at the next refresh', async ({ terminal }) => {
  const dir = fixture();
  const { term } = await startTf(terminal, { fixture: dir, env: { GH_TOKEN: 'gho_input_change', TF_WATCH_MS: '500' }, cols: 100, rows: 30 });
  await waitForStatus(term, /tests running/);
  finish(dir);
  await expectTerminal(term.getByText(/tests running/)).notToBeVisible({ timeout: 15_000 });
}, 40_000);

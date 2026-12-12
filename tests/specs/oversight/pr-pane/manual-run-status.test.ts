/**
 * A run Kevin starts from the status menu shows as running on the status row right away, without waiting for the
 * minute-long refresh (#474).
 */
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

const RUNS = 'api.github.com/repos/thekevinscott/twilightfactory/actions/workflows/tests.yml/runs';

const run = (id: number, status: string, conclusion: string | null) => ({
  id,
  status,
  conclusion,
  created_at: '2099-01-01T00:00:00Z',
  head_sha: 'aaa',
  display_title: 'Tests (plain)',
  html_url: `https://github.com/thekevinscott/twilightfactory/actions/runs/${id}`,
});

// GitHub sends an ETag with the run list and a new one when the list changes, so tf's 304 cache is in play.
const listRuns = (dir: string, runs: ReturnType<typeof run>[]) => {
  writeFileSync(path.join(dir, `${RUNS}.json`), JSON.stringify({ total_count: runs.length, workflow_runs: runs }));
  writeFileSync(path.join(dir, `${RUNS}.headers.json`), JSON.stringify({ etag: `"runs-${runs.length}"` }));
};

// pr-pane/status-menu, but the last run is green and young, so tf stops and dispatches nothing itself.
const fixture = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-manual-run-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/pr-pane/status-menu', import.meta.url)), dir, { recursive: true });
  rmSync(path.join(dir, `${RUNS}.json`));
  listRuns(dir, [run(7, 'completed', 'success')]);
  return dir;
};

const started = [run(8, 'queued', null), run(7, 'completed', 'success')];

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');
const isRunList = ({ method, url }: { method: string; url: string }) => method === 'GET' && url.includes('/actions/workflows/tests.yml/runs');

// The refresh stays at its default of a minute, past the wait below, so only the dispatch itself can show the run.
const pickPlainRun = async (terminal: TerminalFactory, beforePick: (dir: string) => void = () => undefined) => {
  const dir = fixture();
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, {
    fixture: dir,
    log: requests.log,
    env: { GH_TOKEN: 'gho_manual_run', XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')) },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#90\s+●/)).toBeVisible();
  await waitForStatus(term, /🟢/);
  await expectTerminal(term.getByText('tests running')).notToBeVisible();
  // Up past the two rows reaches the status row.
  for (let i = 0; i < 3; i += 1) {
    term.keyUp();
  }
  term.keyEnter();
  await expectTerminal(term.getByText('plain run')).toBeVisible();
  beforePick(dir);
  term.keyEnter();
  const dispatch = await requests.next(isDispatch);
  return { term, dir, requests, dispatch };
};

/** The dispatch asks for a plain run on main, and the run list read after it already holds the new run. */
test.skip('After a plain run from the status menu, the status row shows it running when GitHub lists it right away', async ({ terminal }) => {
  const { term, dispatch } = await pickPlainRun(terminal, dir => listRuns(dir, started));
  expect(JSON.parse(dispatch.body)).toEqual({ ref: 'main', inputs: { kind: 'plain' } });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
}, 40_000);

/**
 * As GitHub does: a dispatched run is listed only seconds later, so the first read after the dispatch still misses it.
 * tf keeps reading until it shows up, rather than settling on the stale list.
 */
test.skip('After a plain run from the status menu, the status row shows it running once GitHub lists it, before the next refresh', async ({ terminal }) => {
  const { term, dir, requests, dispatch } = await pickPlainRun(terminal);
  expect(JSON.parse(dispatch.body)).toEqual({ ref: 'main', inputs: { kind: 'plain' } });
  let dispatched = false;
  await requests.next(request => {
    if (isDispatch(request)) {
      dispatched = true;
    }
    return dispatched && isRunList(request);
  });
  listRuns(dir, started);
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
}, 40_000);

/**
 * The status row as the top stop of the pane, whose menu lets Kevin dispatch a plain or measured tests run on main by
 * hand (#163).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test, type TerminalFactory } from 'curtaincall/vitest';

type Term = Awaited<ReturnType<typeof startTf>>['term'];

const ROW_COUNT = 2;

const isDispatch = ({ method, url }: { method: string; url: string }) => method === 'POST' && url.endsWith('/actions/workflows/tests.yml/dispatches');

const reversed = (term: Term, text: string | RegExp) => {
  const [cell] = term.getByText(text).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
  return cell !== undefined && term._getCharAt(cell.row, cell.col).reverse;
};

// The fixture's last run is in progress, so tf itself dispatches nothing.
const pane = async (terminal: TerminalFactory) => {
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/status-menu',
    log: requests.log,
    env: { GH_TOKEN: 'gho_pane', XDG_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), 'tf-config-')) },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#90\s+●/)).toBeVisible();
  await waitForStatus(term, /🟢\s+tests running \(plain\)/);
  return { term, requests };
};

// One more Up than it takes, so this also checks the status row is the top stop.
const toStatus = (term: Term) => {
  for (let i = 0; i < ROW_COUNT + 1; i += 1) {
    term.keyUp();
  }
};

/** The status row is one more stop above the issues, and Down goes back to them. */
test.skip('Up past the oldest row highlights the status row', async ({ terminal }) => {
  const { term } = await pane(terminal);
  toStatus(term);
  await expect.poll(() => reversed(term, 'tests running')).toBe(true);
  expect(reversed(term, '#90')).toBe(false);
  term.keyDown();
  await expect.poll(() => reversed(term, '#90')).toBe(true);
  expect(reversed(term, 'tests running')).toBe(false);
});

/** The menu offers both kinds of run. Closing it must not dispatch anything. */
test.skip('Enter on the status row opens a menu of runs, and Esc closes it without dispatching', async ({ terminal }) => {
  const { term, requests } = await pane(terminal);
  toStatus(term);
  await expect.poll(() => reversed(term, 'tests running')).toBe(true);
  term.keyEnter();
  await expectTerminal(term.getByText('plain run')).toBeVisible();
  await expectTerminal(term.getByText('measured run')).toBeVisible();
  term.keyEscape();
  await expectTerminal(term.getByText('measured run')).notToBeVisible();
  expect(requestLog(requests.log).filter(isDispatch)).toEqual([]);
});

/** The pick becomes a workflow dispatch on main with its kind, and tf says it started one. */
test.skip('Picking a run dispatches tests.yml on main and says so', async ({ terminal }) => {
  const { term, requests } = await pane(terminal);
  toStatus(term);
  await expect.poll(() => reversed(term, 'tests running')).toBe(true);
  term.keyEnter();
  await expectTerminal(term.getByText('measured run')).toBeVisible();
  term.keyDown();
  term.keyEnter();
  const dispatch = await requests.next(isDispatch);
  expect(JSON.parse(dispatch.body)).toEqual({ ref: 'main', inputs: { kind: 'measured' } });
  await expectTerminal(term.getByText('tf: started a measured run on main')).toBeVisible();
});

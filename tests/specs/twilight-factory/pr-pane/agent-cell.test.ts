import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setImmediate } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

type Term = ReturnType<typeof startTf>['term'];

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/red-fixer/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const cellAt = (term: Term, text: string | RegExp) => {
  const [cell] = term.getByText(text).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's style
  return cell === undefined ? undefined : { ...cell, ...term._getCharAt(cell.row, cell.col) };
};

const highlighted = (term: Term, text: string | RegExp) =>
  vi.waitFor(() => {
    if (!cellAt(term, text)?.reverse) { throw new Error(`${text} is not highlighted`); }
  });

const asksTheModel = ({ url }: { url: string }) => url.includes('/chat/completions');

// `next` resolves before the proxy answers, so let the first turn be answered from the start fixture before switching.
const answered = () => setImmediate();

// red-fixer/working finds main red with no red issue, so tf starts the red fixer. Once it asks the model, the session
// switches to red-fixer/working-filed, which lists #40.
const withFixer = async (terminal) => {
  const requests = await proxyRequests();
  const { term } = startTf(terminal, {
    fixture: 'red-fixer/working',
    log: requests.log,
    env: { GH_TOKEN: 'gho_red_working', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  });
  await requests.next(asksTheModel);
  await answered();
  proxyEnv('red-fixer/working-filed', requests.log);
  await expectTerminal(term.getByText(/#40\s+🟠/)).toBeVisible({ timeout: 15_000 });
  // The pane and the status read the red issues separately, so the status can trail the switch by one refresh.
  await expectTerminal(term.getByText(/red · #40/)).toBeVisible();
  await expectTerminal(term.getByText('red fixer')).toBeVisible();
  return term;
};

// Two issues, so three Ups reach the status row with one to spare.
const toStatus = async (term: Term) => {
  term.keyUp();
  term.keyUp();
  term.keyUp();
  await highlighted(term, /red · #40/);
};

test('The red fixer gets its own cell on the status row, right of the status', async ({ terminal }) => {
  const term = await withFixer(terminal);
  const status = cellAt(term, /red · #40/);
  const agent = cellAt(term, 'red fixer');
  expect(agent?.row).toBe(status?.row);
  expect(agent?.col).toBeGreaterThan(status?.col ?? Number.POSITIVE_INFINITY);
}, 45_000);

test('Right from the status moves to the agent cell, and Enter there opens the red fixer', async ({ terminal }) => {
  const term = await withFixer(terminal);
  await toStatus(term);
  term.keyRight();
  await highlighted(term, 'red fixer');
  expect(cellAt(term, /red · #40/)?.reverse).toBe(false);
  term.keyEnter();
  await expectTerminal(term.getByText('Subagent fleet inspector')).toBeVisible();
  await expectTerminal(term.getByText('red-fixer')).toBeVisible();
  await expectTerminal(term.getByText('plain run')).notToBeVisible();
}, 45_000);

test('Enter on the status still opens the run menu while an agent is attached', async ({ terminal }) => {
  const term = await withFixer(terminal);
  await toStatus(term);
  term.keyRight();
  await highlighted(term, 'red fixer');
  term.keyLeft();
  await highlighted(term, /red · #40/);
  term.keyEnter();
  await expectTerminal(term.getByText('plain run')).toBeVisible();
  await expectTerminal(term.getByText('Subagent fleet inspector')).notToBeVisible();
}, 45_000);

// A red issue is open, but this tf started no fixer for it.
test('With no agent attached to the status, there is no agent cell', async ({ terminal }) => {
  const term = await waitForStatus(startTf(terminal, { fixture: 'state/red-fixing', env: { GH_TOKEN: 'gho_footer' } }).term, /🔴\s+red · #237/);
  await expectTerminal(term.getByText('red fixer')).notToBeVisible();
});

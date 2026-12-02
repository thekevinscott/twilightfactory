import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

type Term = Awaited<ReturnType<typeof startTf>>['term'];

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

// red-fixer/working finds main failing with no issue, so tf starts the fixer. Once it asks the model, the session
// switches to red-fixer/working-filed, which lists #40.
const withFixer = async (terminal) => {
  const requests = await proxyRequests();
  const { term } = await startTf(terminal, {
    fixture: 'red-fixer/working',
    log: requests.log,
    env: { GH_TOKEN: 'gho_red_working', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  });
  await requests.next(asksTheModel);
  proxyEnv('red-fixer/working-filed', requests.log);
  await expectTerminal(term.getByText(/#40\s+🔨/)).toBeVisible({ timeout: 15_000 });
  // The pane and the status read the issues separately, so the status can trail the switch by one refresh.
  await expectTerminal(term.getByText(/fixing #40/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/(?<!red )fixer · /)).toBeVisible();
  return term;
};

// Two issues, so three Ups reach the status row with one to spare.
const toStatus = async (term: Term) => {
  term.keyUp();
  term.keyUp();
  term.keyUp();
  await highlighted(term, /fixing #40/);
};

test('The fixer gets its own cell on the status row, right of the status', async ({ terminal }) => {
  const term = await withFixer(terminal);
  const status = cellAt(term, /fixing #40/);
  const agent = cellAt(term, /(?<!red )fixer · /);
  expect(agent?.row).toBe(status?.row);
  expect(agent?.col).toBeGreaterThan(status?.col ?? Number.POSITIVE_INFINITY);
}, 45_000);

test('Right from the status moves to the agent cell, and Enter there opens the fixer', async ({ terminal }) => {
  const term = await withFixer(terminal);
  await toStatus(term);
  term.keyRight();
  await highlighted(term, /(?<!red )fixer · /);
  expect(cellAt(term, /fixing #40/)?.reverse).toBe(false);
  term.keyEnter();
  await expectTerminal(term.getByText('Subagent fleet inspector')).toBeVisible();
  await expectTerminal(term.getByText('red-fixer')).toBeVisible();
  await expectTerminal(term.getByText('plain run')).notToBeVisible();
}, 45_000);

test('Enter on the status still opens the run menu while an agent is attached', async ({ terminal }) => {
  const term = await withFixer(terminal);
  await toStatus(term);
  term.keyRight();
  await highlighted(term, /(?<!red )fixer · /);
  term.keyLeft();
  await highlighted(term, /fixing #40/);
  term.keyEnter();
  await expectTerminal(term.getByText('plain run')).toBeVisible();
  await expectTerminal(term.getByText('Subagent fleet inspector')).notToBeVisible();
}, 45_000);

// An issue is open with its fix PR #238, but this tf started no fixer for it, as after a restart. The status says
// fixing; nothing on screen mentions a fixer.
test('With no agent attached to the status, there is no agent cell', async ({ terminal }) => {
  const term = await waitForStatus((await startTf(terminal, { fixture: 'state/red-fixing', env: { GH_TOKEN: 'gho_footer' } })).term, /🟠\s+fixing #237/);
  // Not inside a hyphenated word: pi's footer shows the git branch, which may contain "fixer".
  await expectTerminal(term.getByText(/(?<![\w-])fixer(?![\w-])(?! on #237)/)).notToBeVisible();
});

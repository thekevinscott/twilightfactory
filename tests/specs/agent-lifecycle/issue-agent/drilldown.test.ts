/**
 * The issue drilldown shows the attached agent, or offers the key to start one (#304). Each spec drives a real tf in a terminal against a GitHub fixture where open PR #95 fixes #91, with a fake model that keeps an agent busy.
 */
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

type Term = Awaited<ReturnType<typeof startTf>>['term'];

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/issue-agent/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const highlighted = (term: Term, number: string) => {
  const [cell] = term.getByText(number).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
  return cell !== undefined && term._getCharAt(cell.row, cell.col).reverse;
};

// The pane's own rule also says `a agent`; only the drilldown's key hint has `scroll` before it.
const DISPATCH_HINT = /scroll · a agent/;

// #91 is the newest open issue, so Up from the input box selects it. Open PR #95 fixes #91.
// The fake model keeps a dispatched agent busy running `sleep`.
const selectNewest = async (terminal: Parameters<typeof startTf>[0], token: string) => {
  const { term } = await startTf(terminal, {
    fixture: 'issue-agent/drilldown',
    env: { GH_TOKEN: token, PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText(/#91\s+●/)).toBeVisible({ timeout: 15_000 });
  term.keyUp();
  await vi.waitFor(() => {
    if (!highlighted(term, '#91')) {
      throw new Error('#91 is not highlighted');
    }
  });
  return term;
};

const openDrilldown = async (term: Term) => {
  term.keyEnter();
  await expectTerminal(term.getByText('What happens')).toBeVisible();
};

/** With nothing running, the drilldown's own hint offers `a`, and no agent status line shows. */
test.skip('With no agent on the issue, the drilldown offers the dispatch key', async ({ terminal }) => {
  const term = await selectNewest(terminal, 'gho_drilldown_none');
  await openDrilldown(term);
  await expectTerminal(term.getByText(DISPATCH_HINT)).toBeVisible();
  await expectTerminal(term.getByText(/agent · (?:fixing|waiting|question|completed)/)).notToBeVisible();
}, 30_000);

/** Starting from the drilldown keeps Kevin in it. The agent's phase and its PR appear in place of the dispatch hint. */
test.skip('a in the drilldown starts an agent, and the drilldown shows its phase and PR', async ({ terminal }) => {
  const term = await selectNewest(terminal, 'gho_drilldown_dispatch');
  await openDrilldown(term);
  term.write('a');
  await expectTerminal(term.getByText(/agent · fixing/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('PR #95')).toBeVisible();
  await expectTerminal(term.getByText(DISPATCH_HINT)).notToBeVisible();
  await expectTerminal(term.getByText('What happens')).toBeVisible();
}, 45_000);

/** An agent started from the list must show in the drilldown too, so it doesn't matter where Kevin started it. */
test.skip('An agent dispatched from the row shows in the drilldown', async ({ terminal }) => {
  const term = await selectNewest(terminal, 'gho_drilldown_row');
  term.write('a');
  await expectTerminal(term.getByText(/#91\s+🟡/)).toBeVisible({ timeout: 15_000 });
  await openDrilldown(term);
  await expectTerminal(term.getByText(/agent · fixing/)).toBeVisible();
  await expectTerminal(term.getByText('PR #95')).toBeVisible();
}, 45_000);

/** Enter jumps from the drilldown into the agent's session, so Kevin can read what it is doing. */
test.skip('Enter in the drilldown opens the attached agent session', async ({ terminal }) => {
  const term = await selectNewest(terminal, 'gho_drilldown_enter');
  await openDrilldown(term);
  term.write('a');
  await expectTerminal(term.getByText(/agent · fixing/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('Enter agent session')).toBeVisible();
  term.keyEnter();
  await expectTerminal(term.getByText('Subagent fleet inspector')).toBeVisible();
  await expectTerminal(term.getByText('issue-agent')).toBeVisible();
}, 45_000);

const rowOf = (term: Term, text: string | RegExp) => term.getByText(text).cells[0]?.row ?? -1;

/** With an agent running, the drilldown shows both at once: the issue on top, then the key hint, then the agent's session. */
test.skip('With an active agent, the drilldown splits: the issue on top, the agent below', async ({ terminal }) => {
  const term = await selectNewest(terminal, 'gho_drilldown_split');
  await openDrilldown(term);
  term.write('a');
  await expectTerminal(term.getByText(/agent · fixing/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('Subagent fleet inspector')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('What happens')).toBeVisible();
  await expectTerminal(term.getByText(/scroll · Enter agent session/)).toBeVisible();
  await vi.waitFor(() => {
    const issue = rowOf(term, 'What happens');
    const hint = rowOf(term, /scroll · Enter agent session/);
    const agent = rowOf(term, 'Subagent fleet inspector');
    if (!(issue >= 0 && issue < hint && hint < agent)) {
      throw new Error(`issue ${issue}, hint ${hint}, agent ${agent}`);
    }
  });
  await expectTerminal(term.getByText('issue-agent')).toBeVisible();
}, 45_000);

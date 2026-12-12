/**
 * The drilldown of an epic, which lists its sub-issues with their state and agents so Kevin can see an epic's progress in one place (#331).
 */
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, vi } from 'vitest';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';

type Term = Awaited<ReturnType<typeof startTf>>['term'];

const highlighted = (term: Term, number: string) => {
  const [cell] = term.getByText(number).cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall has no public way to read a cell's reverse-video flag
  return cell !== undefined && term._getCharAt(cell.row, cell.col).reverse;
};

const agentDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'tf-agent-'));
  cpSync(fileURLToPath(new URL('../../../fixtures/issue-agent/agent', import.meta.url)), dir, { recursive: true });
  return dir;
};

const openEpic = async (term: Term, epic: string) => {
  await expectTerminal(term.getByText(epic)).toBeVisible({ timeout: 15_000 });
  term.keyUp();
  await vi.waitFor(() => {
    if (!highlighted(term, epic)) {
      throw new Error(`${epic} is not highlighted`);
    }
  });
  term.keyEnter();
};

/** The pr-pane/epics fixture: epic #120 with sub-issues #121 and #122 (open) and #123 (closed). Progress counts the closed one. */
test.skip("An epic's drilldown lists its sub-issues with their state and the epic's progress", async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/epics', env: { GH_TOKEN: 'gho_epics' }, cols: 120, rows: 40 });
  await openEpic(term, '#120');
  await expectTerminal(term.getByText('The epic body says what nesting is for.')).toBeVisible();
  await expectTerminal(term.getByText(/Sub-issues\s+1\/3/)).toBeVisible();
  await expectTerminal(term.getByText(/#121\s+●\s+First child task/)).toBeVisible();
  await expectTerminal(term.getByText(/#122\s+●\s+Second child task/)).toBeVisible();
  await expectTerminal(term.getByText(/#123\s+✅\s+Finished child task/)).toBeVisible();
});

/** A sub-issue is a plain issue, so its drilldown shows its body and no list of its own. */
test.skip("A sub-issue's drilldown has no sub-issue list", async ({ terminal }) => {
  const { term } = await startTf(terminal, { fixture: 'pr-pane/epics', env: { GH_TOKEN: 'gho_epics' }, cols: 120, rows: 40 });
  await openEpic(term, '#120');
  // The drilldown lists #121 too, so it has to be open before Escape and closed before the pane's #121 is waited on.
  await expectTerminal(term.getByText('The epic body says what nesting is for.')).toBeVisible();
  term.keyEscape();
  await expectTerminal(term.getByText('The epic body says what nesting is for.')).notToBeVisible();
  term.keyRight();
  await expectTerminal(term.getByText(/#121\s+●\s+First child task/)).toBeVisible();
  term.keyDown();
  await expect.poll(() => highlighted(term, '#121')).toBe(true);
  term.keyEnter();
  await expectTerminal(term.getByText('The first child body.')).toBeVisible();
  await expectTerminal(term.getByText('Sub-issues')).notToBeVisible();
});

/**
 * pr-pane/epic-agents is pr-pane/epics with a fake model whose every turn runs `sleep 5`, so the agent on #121 keeps working.
 * The drilldown shows that agent, so work under a collapsed epic isn't hidden.
 */
test.skip("An epic's drilldown marks the sub-issues an agent is working on with 🟡", async ({ terminal }) => {
  const { term } = await startTf(terminal, {
    fixture: 'pr-pane/epic-agents',
    env: { GH_TOKEN: 'gho_epic_agents', PI_CODING_AGENT_DIR: agentDir(), TF_REFRESH_MS: '200' },
    cols: 120,
    rows: 40,
  });
  await expectTerminal(term.getByText('#120')).toBeVisible({ timeout: 15_000 });
  term.keyUp();
  await expect.poll(() => highlighted(term, '#120')).toBe(true);
  term.keyRight();
  await expectTerminal(term.getByText(/#121\s+●\s+First child task/)).toBeVisible();
  term.keyDown();
  await expect.poll(() => highlighted(term, '#121')).toBe(true);
  term.write('a');
  await expectTerminal(term.getByText(/#121\s+🟡/)).toBeVisible({ timeout: 15_000 });
  // Left jumps to the epic and Left again collapses it, so only the drilldown lists #121.
  term.keyLeft();
  await expect.poll(() => highlighted(term, '#120')).toBe(true);
  term.keyLeft();
  await expectTerminal(term.getByText('#121')).notToBeVisible();
  term.keyEnter();
  await expectTerminal(term.getByText('The epic body says what nesting is for.')).toBeVisible();
  await expectTerminal(term.getByText(/#121\s+🟡\s+First child task/)).toBeVisible();
  await expectTerminal(term.getByText(/#122\s+●\s+Second child task/)).toBeVisible();
}, 45_000);

/**
 * What Kevin starts by hand from the pane or a command; a session that isn't the active one says so and writes nothing
 * (#625).
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect, vi } from 'vitest';
import { startReadOnly } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The fixed label for a refused write, not tf's own words (#835).
const REFUSED = 'read-only: another session is active';

// The focus ring draws its row in reverse video.
const holdsFocus = (term: Awaited<ReturnType<typeof startReadOnly>>['term'], text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

const openIssue = async (term: Awaited<ReturnType<typeof startReadOnly>>['term'], row: string) => {
  term.write('\x18');
  term.write('\t');
  await vi.waitFor(() => {
    if (!holdsFocus(term, row)()) {
      throw new Error(`${row} does not hold the focus`);
    }
  });
  term.write('\r');
};

const toModel = (log: string, text: string) => requestLog(log).filter(({ url, body }) => url.includes('/v1/messages') && body.includes(text));

/**
 * Pressing `a` on issue #91 shows the fixed read-only label and adds no worktree or model call.
 */
test.skip("A read-only session starts no agent from the issue's start agent button", async ({ terminal }) => {
  const { term, log, cwd } = await startReadOnly(terminal, { mod, fixture: 'claude-code/issue-view' });
  await openIssue(term, '#91 Open and in review');
  await expectTerminal(term.getByText('start agent')).toBeVisible({ timeout: 15_000 });
  term.write('a');
  await expectTerminal(term.getByText(`tf: no agent on #91: ${REFUSED}`)).toBeVisible({ timeout: 15_000 });
  expect(existsSync(path.join(cwd, '.worktrees/issue-91'))).toBe(false);
  expect(toModel(log, 'Work on issue #91')).toEqual([]);
}, 60_000);

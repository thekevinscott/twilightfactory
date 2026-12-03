import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

// A notice that carries a process's output shows in the chat as a fixed message; the output goes to the pane's
// error rows (#849).

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const startWith = async (terminal: Parameters<typeof startClaude>[0], lines: string[]) => {
  const { log } = await proxyRequests();
  const journal = path.join(mkdtempSync(path.join(tmpdir(), 'tf-journal-')), 'journal');
  writeFileSync(journal, [...lines, ''].join('\n'));
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal };
  return startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
};

const rowOf = (term: Awaited<ReturnType<typeof startWith>>, text: string) => term.getByText(text).cells[0]?.row ?? -1;

test("It shows after_pull's failure as a fixed chat message and its output line in the pane's error rows", async ({ terminal }) => {
  const term = await startWith(terminal, ['main: STOP', "notice: after_pull failed: a.ts(3,1): error TS2304: Cannot find name 'x'."]);
  await expectTerminal(term.getByText('tf: rebuild after pull failed')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('ERROR')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('error TS2304')).toBeVisible();
  expect(rowOf(term, 'error TS2304')).toBeGreaterThanOrEqual(rowOf(term, 'ERROR'));
  expect(term.getByText('after_pull failed').cells).toEqual([]);
});

test("It shows git's reason main did not pull only in the pane's error rows", async ({ terminal }) => {
  const term = await startWith(terminal, ['main: STOP', 'notice: did not pull main: fatal: unable to access the remote GIT_SAYS_THIS']);
  await expectTerminal(term.getByText('tf: did not pull main')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('GIT_SAYS_THIS')).toBeVisible({ timeout: 15_000 });
  expect(rowOf(term, 'GIT_SAYS_THIS')).toBeGreaterThanOrEqual(rowOf(term, 'ERROR'));
  expect(term.getByText('tf: did not pull main: fatal').cells).toEqual([]);
});

test("It keeps tf's own reason main did not pull in the chat", async ({ terminal }) => {
  const term = await startWith(terminal, ['main: STOP', 'notice: did not pull main: uncommitted changes']);
  await expectTerminal(term.getByText('tf: did not pull main: uncommitted changes')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('ERROR')).notToBeVisible();
});

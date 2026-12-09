/**
 * A notice that carries a process's output shows in the chat as a fixed message; the output goes to the pane's error
 * rows (#849). Raw output never reaches the chat.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { loopJournal, startClaude } from '../../claude-code.ts';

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

/**
 * A failed rebuild after a pull shows as a fixed label under the pane's ERROR row, and the chat gets only `tf: rebuild
 * after pull failed`. None of the build's output reaches the pane: the mod shows only fixed labels (#835, #2310).
 */
test("It shows after_pull's failure as a fixed label in the pane, with none of the build's output", async ({ terminal }) => {
  const term = await startWith(terminal, ['main: STOP', 'notice: after_pull failed: error: Recipe `install` failed on line 20 with exit code 1']);
  await expectTerminal(term.getByText('tf: rebuild after pull failed')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('ERROR')).toBeVisible({ timeout: 15_000 });
  const chatRows = term.getByText('tf: rebuild after pull failed').cells.map(cell => cell.row);
  const paneRows = term
    .getByText('rebuild after pull failed')
    .cells.map(cell => cell.row)
    .filter(row => !chatRows.includes(row));
  expect(paneRows.length).toBeGreaterThan(0);
  expect(paneRows[0]).toBeGreaterThanOrEqual(rowOf(term, 'ERROR'));
  expect(term.getByText('Recipe').cells).toEqual([]);
  expect(term.getByText('exit code 1').cells).toEqual([]);
  expect(term.getByText('after_pull failed').cells).toEqual([]);
});

/** A failed pull of main shows a fixed label in the pane, never git's stderr, and the next good pull clears it (#1826). */
test("It shows a failed pull of main as a fixed label in the pane, with none of git's stderr", async ({ terminal }) => {
  const term = await startWith(terminal, ['main: STOP', "notice: did not pull main: ERROR: Repository 'owner/repo' is disabled. GIT_SAYS_THIS"]);
  await expectTerminal(term.getByText('tf: did not pull main')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText("couldn't pull main")).toBeVisible({ timeout: 15_000 });
  expect(rowOf(term, "couldn't pull main")).toBeGreaterThanOrEqual(rowOf(term, 'ERROR'));
  expect(term.getByText('GIT_SAYS_THIS').cells).toEqual([]);
  expect(term.getByText('is disabled').cells).toEqual([]);
});

/** A pull with nothing new still counts as good, so an old failure doesn't linger once main pulls again (#1826). */
test('A later successful pull of main clears the label, even when main had nothing new', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const journal = loopJournal();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_JOURNAL: journal.file };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  journal.write('main: STOP');
  journal.write('notice: did not pull main: ERROR: Repository is disabled. GIT_SAYS_THIS');
  await expectTerminal(term.getByText("couldn't pull main")).toBeVisible({ timeout: 15_000 });
  journal.write('notice: pulled main: already up to date');
  await expectTerminal(term.getByText("couldn't pull main")).notToBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('ERROR')).notToBeVisible();
});

/** When the reason is tf's own words, such as uncommitted changes, it is safe to show in the chat and is not an error. */
test("It keeps tf's own reason main did not pull in the chat", async ({ terminal }) => {
  const term = await startWith(terminal, ['main: STOP', 'notice: did not pull main: uncommitted changes']);
  await expectTerminal(term.getByText('tf: did not pull main: uncommitted changes')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('ERROR')).notToBeVisible();
});

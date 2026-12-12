/**
 * A search field, hidden by default, that / opens and that narrows the issue list as Kevin types (#1648).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { vi } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const COLS = 160;

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

type Term = ReturnType<typeof startClaude>;

// The focus ring draws its element in reverse video.
const ringHolds = (term: Term, pattern: RegExp) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: COLS }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join(''),
  ).some(text => pattern.test(text));

const until = (check: () => boolean) =>
  vi.waitFor(
    () => {
      if (!check()) {
        throw new Error('not yet');
      }
    },
    { timeout: 15_000 },
  );

/**
 * Typing `last week` hides #91 and keeps #90. Esc closes the field and brings the whole list back, so a search never hides
 * issues for good.
 */
test.skip('/ opens a search field that narrows the list to matching issues, and Esc shows the full list again', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('tf-mod/issue-states', log), GH_TOKEN: 'gho_mod' }, cols: COLS, cwd: gitRepo() });
  await expectTerminal(term.getByText(/#91 Open and in review/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#90 Open since last week/)).toBeVisible();
  await expectTerminal(term.getByText('Search')).notToBeVisible();
  term.write('\x18');
  term.write('\t');
  await until(ringHolds(term, /#91 /));
  term.write('/');
  await expectTerminal(term.getByText('Search')).toBeVisible({ timeout: 15_000 });
  // The mod reverses the label as soon as it asks for the ring, before the field has the keys; only the field's cursor,
  // one reversed blank cell while it is empty, shows it does. Typing before that sent the text to the prompt (#2398).
  await until(ringHolds(term, /^Search $/));
  term.write('last week');
  await expectTerminal(term.getByText(/#91 Open and in review/)).notToBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#90 Open since last week/)).toBeVisible();
  term.write('\x1b');
  await expectTerminal(term.getByText('Search')).notToBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 Open and in review/)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#90 Open since last week/)).toBeVisible();
}, 60_000);

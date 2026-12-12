/**
 * The focus ring on a passing main's status must be visible (#1068).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const COLS = 160;

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its element in reverse video: each row's reversed text, blank rows dropped.
const ringed = (term: ReturnType<typeof startClaude>) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: COLS }, (__, col) => term._getCharAt(row, col))
      .filter(cell => cell.reverse)
      .map(cell => cell.data)
      .join(''),
  ).filter(text => text.trim() !== '');

/**
 * A passing main's status reads only its icon, so Up from the list rang it with nothing drawn (#1068). The ring must land
 * on one visible element, and not on review, release or ⚙.
 */
test.skip('Up from the first issue rings a passing status where it can be seen', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('claude-code/status-ring-green', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: COLS, cwd: gitRepo() });
  await expectTerminal(term.getByText(/🟢.*release/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/#91 /));
  term.write('\x1b[A');
  await expect.poll(ringed(term)).not.toContainEqual(expect.stringMatching(/#91 /));
  await expect.poll(ringed(term)).toEqual([expect.stringMatching(/\S/)]);
  expect(ringed(term)()).not.toContainEqual(expect.stringMatching(/^(?:review|release|⚙)/));
}, 60_000);

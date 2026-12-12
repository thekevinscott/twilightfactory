/**
 * Up from an empty prompt reaches the pane even when there are no open issues (#1082).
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
 * With no open issues, Up from an empty prompt still gives the pane the keys, on the status row (#1082). Before, there was
 * no row to land on and the keys stayed in the prompt.
 */
test.skip('Up from an empty prompt with no open issues rings the status row', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('claude-code/up-empty', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: COLS, cwd: gitRepo() });
  await expectTerminal(term.getByText(/🟢.*release/)).toBeVisible({ timeout: 15_000 });
  term.write('\x1b[A');
  await expect.poll(ringed(term)).toEqual([expect.stringMatching(/passing/)]);
}, 60_000);

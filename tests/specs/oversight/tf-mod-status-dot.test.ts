/**
 * The status row's dot cell stays blank while main is passing (#991).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/** A passing main draws no dot beside its green status, only the emoji (#991). */
test.skip('The status row leaves the dot cell blank while main is passing', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/green-recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(/🟢.*release/)).toBeVisible({ timeout: 15_000 });
  const [state] = term.getByText('🟢').cells;
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  const row = Array.from({ length: 160 }, (_, col) => term._getCharAt(state?.row ?? 0, col).data).join('');
  expect(row).not.toMatch(/[◯●]/);
}, 60_000);

import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';
import { repo } from '../twilight-factory/review/review-repos.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const ringed = (term: ReturnType<typeof startClaude>) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: 160 }, (__, col) => term._getCharAt(row, col)).filter(cell => cell.reverse).map(cell => cell.data).join(''),
  );

// A diff of 30000 lines drawn line by line is a tree past the host's 20000-node cap, which skips the render (#870).
test('A review of a huge diff still draws, under the node cap', async ({ terminal }) => {
  const big = Array.from({ length: 30_000 }, (_, index) => `line ${index}`).join('\n');
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: repo({ 'big.txt': `${big}\n` }).dir });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/review [▱▰]+ /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/#91 /));
  term.write('\x1b[A');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/tests running \(plain\)$/));
  term.write('\x1b[C');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/^review /));
  term.write('\r');
  await expectTerminal(term.getByText('diff --git a/big.txt b/big.txt')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('line 0')).toBeVisible();
  expect(term.getByText('hook skipped').cells).toHaveLength(0);
  // The rest of the diff is a page away: Tab from back stops on the file's header, then on the next page's row.
  term.write('\t');
  await expect.poll(ringed(term)).toContain('diff --git a/big.txt b/big.txt');
  term.write('\t');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/^↓ lines 2001–4000 of \d+$/));
  term.write('\r');
  await expectTerminal(term.getByText(/↑ lines 1–2000 of \d+/)).toBeVisible();
  expect(term.getByText('hook skipped').cells).toHaveLength(0);
});

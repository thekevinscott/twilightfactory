import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';
import { repo } from '../twilight-factory/review/review-repos.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const COLS = 160;

const ringed = (term: ReturnType<typeof startClaude>) => () =>
  Array.from({ length: 40 }, (_, row) =>
    // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
    Array.from({ length: COLS }, (__, col) => term._getCharAt(row, col)).filter(cell => cell.reverse).map(cell => cell.data).join(''),
  );

const rows = (term: ReturnType<typeof startClaude>) =>
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell.
  Array.from({ length: 40 }, (_, row) => Array.from({ length: COLS }, (__, col) => term._getCharAt(row, col)?.data ?? ' ').join(''));

test('A diff line wider than the pane wraps under its + gutter instead of being cut off', async ({ terminal }) => {
  const words = Array.from({ length: 60 }, (_, index) => `word${index}`).join(' ');
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: COLS, cwd: repo({ 'long.txt': `${words} TAILMARK\n` }).dir });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/review [▱▰]+/)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/#91 /));
  term.write('\x1b[A');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/tests running \(plain\)$/));
  term.write('\x1b[C');
  await expect.poll(ringed(term)).toContainEqual(expect.stringMatching(/^review/));
  term.write('\r');
  await expectTerminal(term.getByText('diff --git a/long.txt b/long.txt')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('TAILMARK')).toBeVisible();
  const tail = rows(term).find(row => row.includes('TAILMARK')) ?? '';
  expect(tail).toMatch(/^│ \+\S*.*TAILMARK/);
  expect(tail).not.toContain('word0 ');
});

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// The focus ring draws its row in reverse video.
const holdsFocus = (term: ReturnType<typeof startClaude>, text: string) => () => {
  const { cells } = term.getByText(text);
  // biome-ignore lint/nursery/noDanglingUnderscore: curtaincall's one way to read a cell's style.
  return cells.length > 0 && cells.every(({ row, col }) => term._getCharAt(row, col).reverse);
};

// Pull request #92 closes #91, so tf's pull-request machine starts its agents: the pane offers none.
test('It offers no start agent on an issue an open pull request closes, in its view or by a on its row', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-view-open-pr', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  // Keys sent together reach the prompt as one chunk of text, so Enter waits until the a is taken.
  term.write('a');
  await expectTerminal(term.getByText('tf: no agent: a pull request closes #91')).toBeVisible();
  term.write('\r');
  await expectTerminal(term.getByText('Last line of the body')).toBeVisible({ timeout: 15_000 });
  term.write('a');
  await expectTerminal(term.getByText('Esc back')).toBeVisible();
  expect(term.getByText('start agent').cells).toEqual([]);
  expect(existsSync(path.join(cwd, '.worktrees/issue-91'))).toBe(false);
}, 60_000);

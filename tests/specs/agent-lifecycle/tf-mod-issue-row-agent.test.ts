/** The a key starts an agent straight from the issue list (#569). */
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

/**
 * a works from the list without opening the issue, and the agent gets its own worktree so it never touches the main
 * checkout (#569).
 */
test.skip('It starts an agent on the ringed issue row when a is pressed in the list, in a worktree of its own', async ({ terminal }) => {
  const { log, next } = await proxyRequests();
  const cwd = gitRepo();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('claude-code/issue-view', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('a');
  const toAgent = ({ url, body: sent }: { url: string; body: string }) => url.includes('/v1/messages') && sent.includes('Work on issue #91');
  const { body } = await next(toAgent);
  expect(body).toContain('https://github.com/thekevinscott/twilightfactory/issues/91');
  expect(existsSync(path.join(cwd, '.worktrees/issue-91'))).toBe(true);
  // The list stays: a starts the agent without opening the issue.
  expect(term.getByText('start agent').cells).toEqual([]);
}, 60_000);

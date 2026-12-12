/**
 * The a key starts an agent in any repository, not only in twilightfactory (#1330).
 */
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
 * The tf-worker agent type lived only in twilightfactory's .claude/agents, so in any other repository `a` started
 * nothing. The mod brings the agent type itself (#1330).
 */
test.skip('a starts a tf-worker in a repository with no agent types of its own', async ({ terminal }) => {
  const { log, next } = await proxyRequests();
  const cwd = gitRepo();
  const env = { ...proxyEnv('claude-code/issue-view', log), GH_TOKEN: 'gho_mod', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible({ timeout: 15_000 });
  term.write('\x18');
  term.write('\t');
  await expect.poll(holdsFocus(term, '#91 Open and in review')).toBe(true);
  term.write('a');
  await expectTerminal(term.getByText(/tf: (?:no )?agent on #91/)).toBeVisible({ timeout: 15_000 });
  expect(term.getByText('tf: no agent on #91').cells.length, 'the pane says no agent started').toBe(0);
  const request = await next(({ url, body }) => url.includes('/v1/messages') && body.includes('Work on issue #91'));
  expect(request.body).toContain("You are one of twilight factory's (tf's) agents.");
}, 60_000);

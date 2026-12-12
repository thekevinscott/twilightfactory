/**
 * The mod no longer has a /flakes command (#930).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/** Claude Code reports /flakes as unknown, and no request ever carries the old flake audit's prompt. */
test.skip('The mod registers no /flakes command', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  term.submit('/flakes');
  await expectTerminal(term.getByText(/Unknown (?:skill|command): \/?flakes/)).toBeVisible({ timeout: 15_000 });
  expect(requestLog(log).filter(({ url, body }) => url.includes('/v1/messages') && String(body).includes('You audit this repository'))).toEqual([]);
}, 60_000);

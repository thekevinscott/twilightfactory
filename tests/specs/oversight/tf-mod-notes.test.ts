/**
 * Each issue row ends with tf's latest comment, so Kevin sees what tf last did without opening the issue (#572).
 */
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/**
 * The note can come from the issue or from the pull request that closes it (#92 here). Comments by others,
 * such as `Any news here?`, never show.
 */
test.skip("It ends each issue's row with tf's latest comment on it or on the pull request that closes it", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('tf-mod/notes', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 Open and in review +#92 tf started the conflict resolver at sha92\./)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#90 Open since last week +tf started a new agent on this issue \(2 of 3\)\./)).toBeVisible();
  expect(term.getByText('Any news here?').cells).toEqual([]);
});

import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// /clear starts a new session and fires no session.start, so the mod's commands must come back another way (#929).
const cleared = async (terminal: Parameters<typeof startClaude>[0]) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  term.submit('/clear');
  return term;
};

test('It still opens the pane from /twilightfactory after /clear', async ({ terminal }) => {
  const term = await cleared(terminal);
  term.submit('/twilightfactory');
  await expectTerminal(term.getByText('tf pane opened')).toBeVisible({ timeout: 15_000 });
});

test('It still starts the flake auditor from /flakes after /clear', async ({ terminal }) => {
  const term = await cleared(terminal);
  term.submit('/flakes');
  await expectTerminal(term.getByText('tf: started the flake auditor')).toBeVisible({ timeout: 15_000 });
});

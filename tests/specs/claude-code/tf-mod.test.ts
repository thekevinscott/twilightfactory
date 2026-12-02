import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// tf's mod, in real Claude Code, in a clone of the repository the fixture answers for.
const start = async (terminal: Parameters<typeof startClaude>[0], cols: number) => {
  const { log } = await proxyRequests();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod' };
  const term = startClaude(terminal, { mod, env, cols, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  return { term, log };
};

test('It shows the state of main and the issues in a pane nobody asked for', async ({ terminal }) => {
  const { term, log } = await start(terminal, 160);
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible();
  await expectTerminal(term.getByText(/#90 /)).toBeVisible();
  // The mod only reads: it changes nothing on GitHub.
  expect(requestLog(log).filter(({ method, url }) => url.includes('api.github.com') && method !== 'GET')).toEqual([]);
});

test('It opens the pane from /tf in a terminal too narrow to seat it unasked', async ({ terminal }) => {
  const { term } = await start(terminal, 100);
  term.submit('/tf');
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#91 /)).toBeVisible();
});

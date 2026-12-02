import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../fixtures/claude-code/mod', import.meta.url));

// No fixture answers Anthropic's hosts, so the proxy refuses every request Claude Code makes.
const start = async (terminal: Parameters<typeof startClaude>[0]) => {
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: proxyEnv('claude-code', log) });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  return { term, log };
};

test('It starts the pinned Claude Code at its prompt with no login and no network', async ({ terminal }) => {
  const { term } = await start(terminal);
  term.write('typed at the prompt');
  await expectTerminal(term.getByText('typed at the prompt')).toBeVisible();
});

test("It opens a mod's pane from the mod's command without calling the model", async ({ terminal }) => {
  const { term, log } = await start(terminal);
  term.submit('/tf-spike');
  await expectTerminal(term.getByText('spike pane opened')).toBeVisible();
  await expectTerminal(term.getByText('#541 drawn by the mod')).toBeVisible();
  expect(requestLog(log).filter(request => request.url.includes('/v1/messages'))).toEqual([]);
});

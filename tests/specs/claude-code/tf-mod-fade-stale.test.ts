import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// #41 closes, then a lagging read of GitHub lists it open again while its row still fades (#715).
test('A completed issue keeps its ✅ while it fades, even when a stale read lists it open again', async ({ terminal }) => {
  const env = { TF_REFRESH_MS: '500', TF_FADE_HOLD_MS: '8000', TF_FADE_MS: '1000' };
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('pr-pane/fading', log), GH_TOKEN: 'gho_mod', ...env }, cols: 160, cwd: gitRepo() });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/#41 Merges second/)).toBeVisible({ timeout: 15_000 });
  proxyEnv('pr-pane/fading-merged', log);
  await expectTerminal(term.getByText(/✅ +#41 Merges second/)).toBeVisible({ timeout: 15_000 });
  proxyEnv('pr-pane/fading', log);
  await sleep(2500);
  expect(term.getByText(/✅ +#41 Merges second/).cells.length).toBeGreaterThan(0);
}, 40_000);

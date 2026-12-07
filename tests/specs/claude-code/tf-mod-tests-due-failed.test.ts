import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// #1302: the pane shows a fixed label for a failing tests_due command, never what the command printed (#835).
test('It shows a failing tests_due command on the status row as a fixed label', async ({ terminal }) => {
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), "tests_due = 'echo nope; exit 1'\n");
  const { log } = await proxyRequests();
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('run/go-plain', log), GH_TOKEN: 'gho_mod', TZ: 'UTC' }, cols: 160, cwd });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  await expectTerminal(term.getByText(/⚠ tests_due failed/)).toBeVisible({ timeout: 15_000 });
  expect(term.getByText('nope').cells).toEqual([]);
});

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const start = async (terminal: Parameters<typeof startClaude>[0], cols: number) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, '.claude'));
  writeFileSync(path.join(cwd, '.claude/settings.local.json'), JSON.stringify({ permissions: { defaultMode: 'default' } }));
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('tf-mod/many-agents', log), GH_TOKEN: 'gho_mod' }, cols, cwd });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  term.submit('work on #671 #685 #687 #670 #673');
  return term;
};

// The model's first answers start six agents at once; every later one fails, so each keeps retrying, still running.
test('With more agents than the status row fits, it shows their count and the numbers that fit, and no word is cut', async ({ terminal }) => {
  const term = await start(terminal, 160);
  await expectTerminal(term.getByText(/tests running \(plain\) +▶ 6 agents: +#671 +#685 +#687 +#687 +#670 +#673 +review .*\b0\/1000 +release\b/)).toBeVisible({ timeout: 15_000 });
});

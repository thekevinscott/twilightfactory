/** The retired `[agents]` config table (#810). */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'curtaincall/vitest';

const repoWith = (config: string) => {
  const repo = gitRepo();
  writeFileSync(path.join(repo, '.twilightfactory.toml'), config);
  mkdirSync(path.join(repo, 'src'));
  return path.join(repo, 'src');
};

/** Auto mode is gone (#810), so its `[agents]` table is a key tf no longer knows and gets the usual unknown-key warning. */
test.skip('An [agents] table shows the unknown-key warning', async ({ terminal }) => {
  const cwd = repoWith('[agents]\nauto = true\nmax_running = 1\n');
  const { term } = await startTf(terminal, { fixture: 'state/tests-due', cwd, cols: 160, env: { GH_TOKEN: 'gho_footer' } });
  await waitForStatus(term, /🔵\s+tests due · ⚠ \.twilightfactory\.toml: unknown key agents/);
});

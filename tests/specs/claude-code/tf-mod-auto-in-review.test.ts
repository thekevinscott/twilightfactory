import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// #90 has no worktree here, but open PR #95 from issue-90 closes it: an agent started elsewhere is on it.
test('With [agents] auto on, the mod skips an issue that an open pull request closes', async ({ terminal }) => {
  const { log, next } = await proxyRequests();
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[agents]\nauto = true\nmax_running = 1\n');
  startClaude(terminal, { mod, env: { ...proxyEnv('tf-mod/auto-in-review', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd });
  const toAgent = ({ url, body: sent }: { url: string; body: string }) => url.includes('/v1/messages') && sent.includes('Work on issue #');
  const { body } = await next(toAgent);
  expect(body).toContain('Work on issue #91: https://github.com/thekevinscott/twilightfactory/issues/91');
  expect(existsSync(path.join(cwd, '.worktrees/issue-90'))).toBe(false);
}, 60_000);

/** The mod stays off in the spare process Claude Code keeps warm for background sessions (#655). */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude, systemdCalls } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/**
 * Claude Code keeps a spare process warm for its next background session, named `claude bg-spare`. Nobody sees it, so
 * it must not become tf's active session or start agents (#655).
 */
test.skip('It registers no session and starts no agents in a background spare Claude Code process', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const calls = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const cwd = gitRepo();
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_SYSTEMD_LOG: calls };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd, argv0: 'claude bg-spare' });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  // The mod says so once it has decided to stay off (#1320).
  await expectTerminal(term.getByText('tf: off in a background session')).toBeVisible({ timeout: 15_000 });
  expect(systemdCalls(calls)).toEqual([]);
  expect(requestLog(log).filter(({ url, body }) => url.includes('/v1/messages') && body.includes('Work on issue #'))).toEqual([]);
}, 60_000);

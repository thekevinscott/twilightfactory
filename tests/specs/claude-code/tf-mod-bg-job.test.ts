import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { claudeVersion, startClaude, systemdCalls } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

// A background job, such as a fork of an earlier session, runs as a child of `claude bg-pty-host` (#663).
// Nobody sees it, so it must not become tf's active session or start agents.
test('It registers no session and starts no agents in a Claude Code background job', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const calls = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const cwd = gitRepo();
  writeFileSync(path.join(cwd, '.twilightfactory.toml'), '[agents]\nauto = true\nmax_running = 1\n');
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_SYSTEMD_LOG: calls };
  const term = startClaude(terminal, { mod, env, cols: 160, cwd, parent: 'claude bg-pty-host' });
  await expectTerminal(term.getByText(`Claude Code v${claudeVersion}`)).toBeVisible({ timeout: 15_000 });
  // A session that isn't a background job starts its units and its first agent well within this.
  await sleep(10_000);
  expect(systemdCalls(calls)).toEqual([]);
  expect(requestLog(log).filter(({ url, body }) => url.includes('/v1/messages') && body.includes('Work on issue #'))).toEqual([]);
}, 60_000);

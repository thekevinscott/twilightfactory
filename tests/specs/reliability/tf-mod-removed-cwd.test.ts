/**
 * The mod keeps working when the worktree its session started in is removed (#903).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { clockTicks, startClaude, systemdCalls } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

/**
 * tf removes a merged issue's worktree, even one a session sits in (#903). Later starts of the loop must run from the main
 * checkout, not the missing folder.
 */
test.skip("It keeps starting tf's loop from the main checkout once the session's worktree is removed", async ({ terminal }) => {
  const { log } = await proxyRequests();
  const repo = realpathSync(gitRepo());
  const worktree = path.join(repo, '.worktrees', 'issue-1');
  execFileSync('git', ['worktree', 'add', '-q', worktree, '-b', 'issue-1'], { cwd: repo, stdio: 'ignore' });
  const systemd = path.join(mkdtempSync(path.join(tmpdir(), 'tf-systemd-')), 'argv');
  const env = { ...proxyEnv('pr-pane/recent', log), GH_TOKEN: 'gho_mod', TF_SYSTEMD_LOG: systemd, TF_REFRESH_MS: '300' };
  startClaude(terminal, { mod, env, cols: 160, cwd: worktree });
  await expect.poll(() => clockTicks(systemd), { timeout: 15_000 }).toBeGreaterThan(0);
  execFileSync('git', ['worktree', 'remove', '--force', worktree], { cwd: repo, stdio: 'ignore' });
  const removed = clockTicks(systemd);
  await expect.poll(() => clockTicks(systemd), { timeout: 15_000 }).toBeGreaterThan(removed + 2);
  const loops = systemdCalls(systemd).filter(call => call.includes('--unit=tf-run-thekevinscott-twilightfactory'));
  expect(loops.at(-1)).toContain(`--working-directory=${repo}`);
}, 60_000);

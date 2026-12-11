/**
 * The status row stays short while agents run, since agents show on their issue rows (#696).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect as expectTerminal } from 'curtaincall';
import { test } from 'curtaincall/vitest';
import { expect } from 'vitest';
import { startClaude } from '../../claude-code.ts';

const mod = fileURLToPath(new URL('../../../packages/twilight-factory/mod', import.meta.url));

const settle = () =>
  new Promise(resolve => {
    setTimeout(resolve, 3000);
  });

/**
 * The model's first answers start six agents at once; every later one fails, so each keeps retrying, still running. Agents
 * show as a robot on their issue rows (#659), so the first row holds only status, review and release, as tf's does (#711).
 */
test('With agents running, the status row holds only status, review and release', async ({ terminal }) => {
  const { log } = await proxyRequests();
  const cwd = gitRepo();
  mkdirSync(path.join(cwd, '.claude'));
  writeFileSync(path.join(cwd, '.claude/settings.local.json'), JSON.stringify({ permissions: { defaultMode: 'default' } }));
  const term = startClaude(terminal, { mod, env: { ...proxyEnv('tf-mod/many-agents', log), GH_TOKEN: 'gho_mod' }, cols: 160, cwd });
  await expectTerminal(term.getByText('tests running (plain)')).toBeVisible({ timeout: 15_000 });
  term.submit('work on #671 #685 #687 #670 #673');
  await expectTerminal(term.getByText('Work issue #673 in its worktree')).toBeVisible({ timeout: 15_000 });
  // The mod reads the session's agents every two seconds.
  await settle();
  await expectTerminal(term.getByText(/tests running \(plain\) +review +release\b/)).toBeVisible();
  expect(term.getByText('▶').cells).toEqual([]);
});

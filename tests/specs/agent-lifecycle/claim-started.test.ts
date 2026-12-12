/**
 * Claiming an issue whose agent the pane's `a` key already started. A "Claimed again" comment there counted as a change, so tf
 * started a second agent on #1125 once the first finished, instead of delivering its commits (#1250). Driven through
 * `tf claim --started` (#2370).
 */
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

/** With the agent already started, claiming only adds the `claim` label. There is no complete label left to drop (#1463). */
test.skip('Claiming an issue whose agent the pane already started posts no comment and touches no label but claim', async () => {
  const cwd = gitRepo();
  const file = path.join(cwd, '.worktrees', 'issue-12', '.state', 'agent', 'agent.json');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ state: 'complete', tries: 1, finished: true }));
  const { log } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv('claim/issue', log), GH_TOKEN: 'gho_claim' };
  await promisify(execFile)(cli[0], [...cli.slice(1), 'claim', '12', '--started'], { cwd, env, encoding: 'utf8' });
  expect(requestLog(log).map(({ method, url }) => `${method} ${new URL(url).pathname}`)).toEqual([
    'POST /repos/thekevinscott/twilightfactory/issues/12/labels',
  ]);
}, 60_000);

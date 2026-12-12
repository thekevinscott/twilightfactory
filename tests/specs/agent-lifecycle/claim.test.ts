/**
 * Re-claiming an issue whose agent finished must start a new agent. Only a change on the target does that, and a comment is one
 * (#1164). With no complete label, the agent's state file says it finished (#1463). Driven through `tf claim` (#2370).
 */
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

// tf counts a comment as a change on its target unless it carries tf's own marker.
const TF_MARKER = '<!-- tf:';

// `tf claim 12` in a checkout whose issue-12 agent left `state`, and the comments it posted, as `<number>/comments` and body.
const claimWith = async (fixture: string, state: object | undefined) => {
  const cwd = gitRepo();
  if (state) {
    const file = path.join(cwd, '.worktrees', 'issue-12', '.state', 'agent', 'agent.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(state));
  }
  const { log } = await proxyRequests();
  const env = { ...process.env, ...proxyEnv(fixture, log), GH_TOKEN: 'gho_claim' };
  await promisify(execFile)(cli[0], [...cli.slice(1), 'claim', '12'], { cwd, env, encoding: 'utf8' });
  return requestLog(log)
    .filter(({ method, url }) => method === 'POST' && /\/issues\/\d+\/comments$/.test(url))
    .map(({ url, body }) => ({ target: url.replace(/.*\/issues\//, ''), body: String(JSON.parse(body).body) }));
};

/** The comment counts as a change on the issue, so tf sees a new last change and starts a fresh agent. */
test.skip('Claiming an issue its agent finished comments on it, so tf starts a new agent', async () => {
  const comments = await claimWith('claim/issue', { state: 'complete', tries: 1, finished: true });
  expect(comments.map(({ target }) => target)).toEqual(['12/comments']);
  expect(comments[0]?.body).not.toContain(TF_MARKER);
}, 60_000);

/** No state file, or an agent still working, means nothing to restart, so claiming leaves the issue quiet. */
test.skip('Claiming an issue no agent finished posts no comment', async () => {
  expect(await claimWith('claim/issue', undefined)).toEqual([]);
  expect(await claimWith('claim/issue', { state: 'working', tries: 1 })).toEqual([]);
}, 60_000);

/** The comment lands on PR #40 rather than the issue, and counts as a change there, so tf restarts the PR's agent (#1668). */
test.skip('Claiming an issue whose agent is done and whose PR is open comments on the PR, so tf restarts its agent', async () => {
  const comments = await claimWith('claim/pull-request', { state: 'complete', tries: 1 });
  expect(comments.map(({ target }) => target)).toEqual(['40/comments']);
  expect(comments[0]?.body).not.toContain(TF_MARKER);
}, 60_000);

/** A working agent needs no nudge, so claiming posts nothing on its PR. */
test.skip('Claiming an issue whose agent is working posts nothing on its open PR', async () => {
  expect(await claimWith('claim/pull-request', { state: 'working', tries: 1 })).toEqual([]);
}, 60_000);

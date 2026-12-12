/**
 * A pull request agent that ends with commits is pushed when its state file says so, not on the next loop tick (#1186).
 * Driven through `tf run` with a tick a minute apart, against a bare origin and fixture GitHub, with the spec answering
 * the agent's start as the Claude Code mod would (#2370).
 */
import { expect, test } from 'vitest';
import { BRANCH, change, delivery, git, PR_STATE, poll, readState, remoteHead, runLoop, worktree, writeState } from './delivery-loop.ts';

/** Marking the state file complete is enough for the commit to reach origin within seconds, so a fix doesn't sit for a minute. */
test('A pull request agent that finishes with commits is pushed without waiting for the next tick', async () => {
  const { origin, checkout, fixture, openPulls } = delivery();
  const dir = worktree(checkout);
  git(dir, 'push', '-q', 'origin', `HEAD:refs/heads/${BRANCH}`);
  openPulls([{ number: 40, ref: BRANCH, sha: git(dir, 'rev-parse', 'HEAD') }], 'CONFLICTING');
  // As CREATE_WORKTREE leaves it, so the first tick starts the agent.
  writeState(dir, PR_STATE, { state: 'not-started', tries: 0 });
  const loop = await runLoop(checkout, fixture.dir, { refresh: 60_000, mod: true });
  await expect.poll(() => loop.starts(40), poll).toBe(1);
  expect(readState(dir, PR_STATE)?.state).toBe('working');
  // A real agent works for minutes. The tick that started it prints this line once it watches for the agent's end (#3681).
  // An earlier tick prints it too, so only one after the start counts: before it, tf's start still waits on working (#3764).
  const sinceStart = () => loop.output().slice(loop.output().indexOf('agent: start'));
  await expect.poll(sinceStart, poll).toMatch(/^watching: agent end of pull request #40$/m);
  const head = change(dir, 'resolve.txt', 'resolved\n', 'Resolve the conflict');
  writeState(dir, PR_STATE, { ...readState(dir, PR_STATE), state: 'complete' });
  await expect.poll(() => remoteHead(origin, BRANCH), { timeout: 10_000, interval: 50 }).toBe(head);
}, 90_000);

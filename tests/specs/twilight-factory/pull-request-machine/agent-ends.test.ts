/** A PR agent that ends with commits is pushed when its state file says so, not on the next loop tick (#1186). */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import type { AgentRequests } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import { type OpenPullRequest, stopAgentEndWatches, tickPullRequest } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import { checkout, fakeGitHub, git, repo, type Request } from '../implementors/fakes.ts';

const pr = (extra: Partial<OpenPullRequest> = {}): OpenPullRequest => ({
  number: 40,
  nodeId: 'PR_40',
  draft: false,
  head: 'fix-thing',
  base: 'main',
  headSha: 'abc',
  url: 'https://github.com/owner/name/pull/40',
  autoMerge: true,
  labels: [],
  ...extra,
});

const conflicted = () =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/comments')) {
      return [];
    }
    if (/\/pulls\/\d+$/.test(pathname)) {
      return { mergeable_state: 'dirty' };
    }
    if (pathname.includes('/commits/')) {
      return { commit: { committer: { date: '2026-12-01T00:00:00Z' } } };
    }
    return {};
  });

const readState = (file: string) => JSON.parse(readFileSync(file, 'utf8'));

// As the Claude Code mod does: it starts the subagent and marks the state file working.
const mod: AgentRequests = {
  start: request => writeFileSync(request.stateFile, JSON.stringify({ ...readState(request.stateFile), state: 'working' })),
  stop: () => undefined,
};

/**
 * Marking the state file complete is enough for the commit to reach origin within seconds, so a fix doesn't sit for a
 * minute.
 */
test("A PR's agent that finishes with commits is pushed without waiting for the next tick", async () => {
  const { cwd, origin } = checkout();
  git(cwd, 'push', '-q', 'origin', 'main:fix-thing');
  const dir = path.join(cwd, '.worktrees', 'fix-thing');
  const fake = conflicted();
  const tick = { github: fake.github, repo, cwd, requests: mod, onAgentEnd: () => void tickPullRequest(tick, pr({ autoMerge: false })) };
  // Auto-merge goes off first, then the agent starts (#1198).
  await tickPullRequest(tick, pr());
  await tickPullRequest(tick, pr({ autoMerge: false }));
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Resolve the conflict');
  const stateFile = path.join(dir, '.state/pr/agent.json');
  writeFileSync(stateFile, JSON.stringify({ ...readState(stateFile), state: 'complete' }));
  const pushedHead = () => git(origin, 'log', '-1', '--format=%s', 'fix-thing');
  await vi.waitFor(() => expect(pushedHead()).toBe('Resolve the conflict'), { timeout: 5000, interval: 50 });
  stopAgentEndWatches();
});

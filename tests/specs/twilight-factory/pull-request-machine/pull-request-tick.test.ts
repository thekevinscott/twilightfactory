/**
 * tf ticks the pull request machine per open PR, runs its implementor, and on AGENT the agent machine with the PR's
 * parameters (#782).
 */
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { tickPullRequest, tickPullRequests } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import type { AgentRequest } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import { pullRequestAgentPrompt } from '../../../../packages/twilight-factory/src/pull-request-agent.ts';
import { git, repo, type Request } from '../implementors/fakes.ts';
import { comment, github, mod, paths, pr, readState, withBranch } from './pull-request-tick-fakes.ts';

// With merge unset, tf turns a pull request's auto-merge on; under trains it leaves a feeder's off (#1802).
const mergeUnset = async () => ({});

/** With nothing calling for an agent, the tick's last request turns auto-merge on, so a quiet pull request can land. */
test('A pull request without auto-merge gets it once nothing calls for an agent (#1198)', async () => {
  const fake = github();
  const state = await tickPullRequest({ github: fake.github, repo, cwd: '.', config: mergeUnset }, pr({ autoMerge: false }));
  expect(state).toBe('SET_TO_AUTOMERGE');
  expect(paths(fake.requests).at(-1)).toBe('POST /graphql');
  expect(String(fake.requests.at(-1)?.body?.query)).toContain('enablePullRequestAutoMerge');
});

/**
 * The first tick makes the worktree on the PR's branch, and only the next starts the agent, as `pr` 40 in that
 * worktree.
 */
test('A conflicted pull request enters the agent machine, which makes its worktree and then starts its agent', async () => {
  const { cwd, dir } = withBranch();
  const fake = github({ mergeable: 'dirty' });
  const started: AgentRequest[] = [];
  const tick = { github: fake.github, repo, cwd, requests: mod(started) };
  expect(await tickPullRequest(tick, pr({ autoMerge: false }))).toBe('AGENT');
  expect(readState(dir)).toEqual({ state: 'not-started', tries: 0 });
  expect(git(dir, 'branch', '--show-current')).toBe('fix-thing');
  expect(started).toEqual([]);
  await tickPullRequest(tick, pr({ autoMerge: false }));
  expect(started.map(request => [request.kind, request.number, request.dir])).toEqual([['pr', 40, dir]]);
  expect(readState(dir)).toMatchObject({ tries: 1, state: expect.stringMatching(/^(?:working|complete)$/) });
});

/**
 * Once the state file says complete, the next tick pushes the agent's commit to the PR's branch. The working agent has
 * turned auto-merge off by now (#915).
 */
test("The PR's agent pushes its commits once it is complete", async () => {
  const { cwd, origin, dir } = withBranch();
  const fake = github({ mergeable: 'dirty' });
  const tick = { github: fake.github, repo, cwd, requests: mod() };
  await tickPullRequest(tick, pr({ autoMerge: false }));
  await tickPullRequest(tick, pr({ autoMerge: false }));
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Resolve the conflict');
  const stateFile = path.join(dir, '.state/pr/agent.json');
  writeFileSync(stateFile, JSON.stringify({ ...readState(dir), state: 'complete' }));
  // The working agent has turned auto-merge off by now (#915).
  await tickPullRequest(tick, pr({ autoMerge: false }));
  expect(git(origin, 'log', '-1', '--format=%s', 'fix-thing')).toBe('Resolve the conflict');
});

// #850: main moving counts as a change on a PR that still conflicts, or its finished agent never runs again.
// #1463: the state file's `finished` records that tf posted the agent's comment, in place of the complete label.
const finishedAgent = (based: string) => {
  const { cwd, dir } = withBranch();
  const fake = github({ mergeable: 'dirty', based });
  const started: AgentRequest[] = [];
  const tick = { github: fake.github, repo, cwd, requests: mod(started) };
  return {
    tick,
    started,
    finish: async () => {
      await tickPullRequest(tick, pr({ autoMerge: false }));
      writeFileSync(path.join(dir, '.state/pr/agent.json'), JSON.stringify({ state: 'complete', tries: 1, seen: '2026-12-02T00:00:00Z', finished: true }));
    },
  };
};

/**
 * Main moving counts as a change on a PR that still conflicts, or its finished agent never runs again (#850). The
 * state file's `finished` stands in for the old complete label (#1463).
 */
test('A conflicted pull request whose agent finished gets another once main has moved since', async () => {
  const { tick, started, finish } = finishedAgent('2026-12-03T00:00:00Z');
  await finish();
  await tickPullRequest(tick, pr({ autoMerge: false }));
  expect(started.map(request => [request.kind, request.number])).toEqual([['pr', 40]]);
});

/** With main unchanged, a new agent would face the same conflict, so tf waits rather than spend one. */
test('A conflicted pull request whose agent finished waits while main has not moved since', async () => {
  const { tick, started, finish } = finishedAgent('2026-12-01T00:00:00Z');
  await finish();
  await tickPullRequest(tick, pr({ autoMerge: false }));
  expect(started).toEqual([]);
});

/**
 * A finished agent's merge can fail, as when a hook refused its commit, and main can stand still for hours, so
 * one that finished with nothing while the PR still conflicts gets another once a backoff has passed (#1865).
 */
test('A conflicted pull request whose agent finished with nothing gets another after a backoff, though main has not moved', async () => {
  const { tick, started, finish } = finishedAgent('2026-12-01T00:00:00Z');
  await finish();
  const stateFile = path.join(tick.cwd, '.worktrees', 'fix-thing', '.state/pr/agent.json');
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  utimesSync(stateFile, dayAgo, dayAgo);
  expect(await tickPullRequest(tick, pr({ autoMerge: false }))).toBe('AGENT');
  expect(started.map(request => [request.kind, request.number])).toEqual([['pr', 40]]);
});

// #915: an agent works on the PR from its start until it has delivered or commented, and auto-merge stays off meanwhile.
const agentAt = (state: object, commit = false) => {
  const { cwd, origin, dir } = withBranch();
  git(cwd, 'fetch', '-q', 'origin', 'fix-thing');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'fix-thing', 'origin/fix-thing');
  if (commit) {
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'Resolve the conflict');
  }
  mkdirSync(path.join(dir, '.state/pr'), { recursive: true });
  writeFileSync(path.join(dir, '.state/pr/agent.json'), JSON.stringify(state));
  const fake = github();
  return { fake, origin, tick: { github: fake.github, repo, cwd, requests: mod() } };
};

const queries = (requests: Request[]) => requests.filter(({ url }) => url.endsWith('/graphql')).map(({ body }) => String(body?.query));

/**
 * An agent works on the PR from its start until it has delivered or commented, and auto-merge stays off meanwhile
 * (#915).
 */
test("A working agent turns off the pull request's auto-merge (#915)", async () => {
  const { fake, tick } = agentAt({ state: 'working', tries: 1, pid: process.pid });
  expect(await tickPullRequest(tick, pr())).toBe('DISABLE_AUTOMERGE');
  expect(queries(fake.requests)).toEqual([expect.stringContaining('disablePullRequestAutoMerge')]);
});

/** With auto-merge already off, the tick stays with the agent and sends GitHub nothing. */
test('A working agent keeps auto-merge off and its pull request in the agent machine (#915)', async () => {
  const { fake, tick } = agentAt({ state: 'working', tries: 1, pid: process.pid });
  expect(await tickPullRequest(tick, pr({ autoMerge: false }))).toBe('AGENT');
  expect(queries(fake.requests)).toEqual([]);
});

/** The gap between asking for an agent and its start is covered, so the PR can't merge in it. */
test('An agent asked for but not yet marked working counts as working (#915)', async () => {
  const { tick } = agentAt({ state: 'not-started', tries: 1 });
  expect(await tickPullRequest(tick, pr())).toBe('DISABLE_AUTOMERGE');
});

/** Complete is not done until its commits are on the PR. Auto-merge goes back on only after the push. */
test('A complete agent with commits not yet pushed is still working, and AGENT pushes them (#915)', async () => {
  const { origin, tick } = agentAt({ state: 'complete', tries: 1 }, true);
  expect(await tickPullRequest(tick, pr())).toBe('DISABLE_AUTOMERGE');
  expect(await tickPullRequest(tick, pr({ autoMerge: false }))).toBe('AGENT');
  expect(git(origin, 'log', '-1', '--format=%s', 'fix-thing')).toBe('Resolve the conflict');
  expect(await tickPullRequest(tick, pr({ autoMerge: false }))).toBe('SET_TO_AUTOMERGE');
});

/** An agent that answered with a comment has delivered, so the PR can merge again. */
test('A complete agent that commented no longer works, so auto-merge goes back on (#915)', async () => {
  const { tick } = agentAt({ state: 'complete', tries: 1, finished: true });
  expect(await tickPullRequest(tick, pr({ autoMerge: false }))).toBe('SET_TO_AUTOMERGE');
});

/** Until tf posts its comment, the agent hasn't delivered, so the PR stays with it. */
test('A complete agent that has not yet commented is still working (#915)', async () => {
  const { tick } = agentAt({ state: 'complete', tries: 1 });
  expect(await tickPullRequest(tick, pr({ autoMerge: false }))).toBe('AGENT');
});

/** A comment Kevin added after tf's own comment and push is new work for an agent. */
test("A comment newer than tf's last comment and push enters the agent machine", async () => {
  const fake = github({
    comments: [comment('tf said this\n\n<!-- tf:agent-comment -->', '2026-12-01T00:00:00Z'), comment('Please rename it', '2026-12-02T00:00:00Z')],
    pushed: '2026-12-01T12:00:00Z',
  });
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr({ autoMerge: false }))).toBe('AGENT');
});

/** A push after the comment answers it, so no agent starts again. */
test('A comment that tf answered with a push leaves the pull request waiting', async () => {
  const fake = github({ comments: [comment('Please rename it', '2026-12-02T00:00:00Z')], pushed: '2026-12-03T00:00:00Z' });
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr())).toBe('WAIT');
});

/** tf's own marked comment answers it, and tf spends no read on the head commit's date. */
test('A comment that tf answered with a comment leaves the pull request waiting, without reading the head', async () => {
  const fake = github({
    comments: [comment('Please rename it', '2026-12-02T00:00:00Z'), comment('Done.\n\n<!-- tf:agent-comment -->', '2026-12-03T00:00:00Z')],
  });
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr())).toBe('WAIT');
  expect(paths(fake.requests).some(line => line.includes('/commits/'))).toBe(false);
});

/** Bot comments such as coverage reports are not requests, so they don't start an agent (#799). */
test("A bot's comment after tf's push leaves the pull request waiting (#799)", async () => {
  const fake = github({
    comments: [comment('Please rename it', '2026-12-02T00:00:00Z'), { ...comment('Coverage report', '2026-12-04T00:00:00Z'), user: { type: 'Bot' } }],
    pushed: '2026-12-03T00:00:00Z',
  });
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr())).toBe('WAIT');
});

/** A train lands a pull request, so its own failed tests run neither blocks it nor starts its agent (#1808). */
test('A pull request with a failed tests run waits without reading its tests runs', async () => {
  const fake = github({
    runs: [{ id: 1, status: 'completed', conclusion: 'failure', head_sha: 'abc', updated_at: '2026-12-02T00:00:00Z' }],
  });
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr({ labels: ['run-ci'] }))).toBe('WAIT');
  expect(paths(fake.requests).some(line => line.includes('/actions/'))).toBe(false);
});

/** Without the mod's agent requests, tf can't start an agent, so it writes no state file either. */
test('With no agent requests from the host, AGENT does nothing', async () => {
  const { cwd, dir } = withBranch();
  const fake = github({ mergeable: 'dirty' });
  expect(await tickPullRequest({ github: fake.github, repo, cwd }, pr({ autoMerge: false }))).toBe('AGENT');
  expect(() => readState(dir)).toThrow();
});

const listed = (number: number, extra: object) => ({
  number,
  node_id: `PR_${number}`,
  head: { ref: `b${number}`, sha: 'abc' },
  base: { ref: 'main' },
  html_url: `https://github.com/owner/name/pull/${number}`,
  draft: false,
  auto_merge: null,
  labels: [],
  ...extra,
});

/** A draft goes ready with auto-merge on, approved or not (#1233). #3 already has auto-merge, so it gets no second request. */
test('Each open pull request is ticked, and a draft is set to auto-merge', async () => {
  const fake = github({ pulls: [listed(1, {}), listed(2, { draft: true }), listed(3, { auto_merge: { merge_method: 'merge' } })] });
  await tickPullRequests({ github: fake.github, repo, cwd: '.', config: mergeUnset }, (_number, error) => {
    throw error;
  });
  const enabled = fake.requests
    .filter(({ body }) => String(body?.query).includes('enablePullRequestAutoMerge'))
    .map(({ body }) => (body?.variables as { pullRequestId: string } | undefined)?.pullRequestId);
  expect(enabled).toEqual(['PR_1', 'PR_2']);
});

/** The agent gets the merge command, the PR's branch, Kevin's comments and where to write its reply. */
test("The agent's prompt names the PR's branches and carries its comments", () => {
  const prompt = pullRequestAgentPrompt(pr(), [comment('Please rename it', '2026-12-02T00:00:00Z')]);
  expect(prompt).toContain('git merge origin/main');
  expect(prompt).toContain('`fix-thing`');
  expect(prompt).toContain('Please rename it');
  expect(prompt).toContain('.state/pr/comment.md');
});

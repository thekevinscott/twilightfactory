import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { type OpenPullRequest, ownTestsFailed, tickPullRequest, tickPullRequests } from '../../../../packages/twilight-factory/src/pull-request-tick.ts';
import type { AgentRequest, AgentRequests } from '../../../../packages/twilight-factory/src/agent-requests.ts';
import { pullRequestAgentPrompt } from '../../../../packages/twilight-factory/src/pull-request-agent.ts';
import { checkout, fakeGitHub, git, repo, type Request } from '../implementors/fakes.ts';

// #782: tf ticks the pull request machine per open PR, runs its implementor, and on AGENT the agent machine with the PR's parameters.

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

const comment = (body: string, createdAt: string) => ({ body, created_at: createdAt, createdAt });

interface World {
  mergeable?: string;
  comments?: { body: string; created_at: string }[];
  pushed?: string;
  based?: string;
  pulls?: object[];
  runs?: object[];
}

const github = ({ mergeable = 'clean', comments = [], pushed = '2026-12-01T00:00:00Z', based = '2026-12-01T00:00:00Z', pulls = [], runs = [] }: World = {}) =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pulls')) {
      return pulls;
    }
    if (pathname.endsWith('/reviews')) {
      return [];
    }
    if (pathname.endsWith('/actions/workflows/tests.yml/runs')) {
      return { total_count: runs.length, workflow_runs: runs };
    }
    if (/\/pulls\/\d+$/.test(pathname)) {
      return { mergeable_state: mergeable };
    }
    if (pathname.endsWith('/comments')) {
      return comments;
    }
    if (pathname.endsWith('/commits/main')) {
      return { commit: { committer: { date: based } } };
    }
    // The head's commit, and its check runs: "Main is green" failed on it after any run here finished (#1200).
    if (pathname.includes('/commits/')) {
      return {
        commit: { committer: { date: pushed } },
        check_runs: [{ name: 'Main is green', status: 'completed', conclusion: 'failure', completed_at: '2026-12-31T00:00:00Z' }],
      };
    }
    return {};
  });

const paths = (requests: Request[]) => requests.map(({ method, url }) => `${method} ${new URL(url).pathname}`);

const withBranch = () => {
  const { cwd, origin } = checkout();
  git(cwd, 'push', '-q', 'origin', 'main:fix-thing');
  return { cwd, origin, dir: path.join(cwd, '.worktrees', 'fix-thing') };
};

const readState = (dir: string) => JSON.parse(readFileSync(path.join(dir, '.state/pr/agent.json'), 'utf8'));

// As the Claude Code mod does: it starts the subagent and marks the state file working, with the change it has seen.
const mod = (started: AgentRequest[] = []): AgentRequests => ({
  start: request => {
    started.push(request);
    const seen = request.seen === undefined ? {} : { seen: request.seen };
    writeFileSync(request.stateFile, JSON.stringify({ ...JSON.parse(readFileSync(request.stateFile, 'utf8')), state: 'working', ...seen }));
  },
  stop: () => undefined,
});

test('A pull request without auto-merge gets it once nothing calls for an agent (#1198)', async () => {
  const fake = github();
  const state = await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr({ autoMerge: false }));
  expect(state).toBe('SET_TO_AUTOMERGE');
  expect(paths(fake.requests).at(-1)).toBe('POST /graphql');
  expect(String(fake.requests.at(-1)?.body?.query)).toContain('enablePullRequestAutoMerge');
});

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

test('A conflicted pull request whose agent finished gets another once main has moved since', async () => {
  const { tick, started, finish } = finishedAgent('2026-12-03T00:00:00Z');
  await finish();
  await tickPullRequest(tick, pr({ autoMerge: false }));
  expect(started.map(request => [request.kind, request.number])).toEqual([['pr', 40]]);
});

test('A conflicted pull request whose agent finished waits while main has not moved since', async () => {
  const { tick, started, finish } = finishedAgent('2026-12-01T00:00:00Z');
  await finish();
  await tickPullRequest(tick, pr({ autoMerge: false }));
  expect(started).toEqual([]);
});

// #1865: a finished agent's merge can fail, as when a hook refused its commit, and main can stand still for hours, so
// one that finished with nothing while the PR still conflicts gets another once a backoff has passed.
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

test("A working agent turns off the pull request's auto-merge (#915)", async () => {
  const { fake, tick } = agentAt({ state: 'working', tries: 1, pid: process.pid });
  expect(await tickPullRequest(tick, pr())).toBe('DISABLE_AUTOMERGE');
  expect(queries(fake.requests)).toEqual([expect.stringContaining('disablePullRequestAutoMerge')]);
});

test('A working agent keeps auto-merge off and its pull request in the agent machine (#915)', async () => {
  const { fake, tick } = agentAt({ state: 'working', tries: 1, pid: process.pid });
  expect(await tickPullRequest(tick, pr({ autoMerge: false }))).toBe('AGENT');
  expect(queries(fake.requests)).toEqual([]);
});

test('An agent asked for but not yet marked working counts as working (#915)', async () => {
  const { tick } = agentAt({ state: 'not-started', tries: 1 });
  expect(await tickPullRequest(tick, pr())).toBe('DISABLE_AUTOMERGE');
});

test('A complete agent with commits not yet pushed is still working, and AGENT pushes them (#915)', async () => {
  const { origin, tick } = agentAt({ state: 'complete', tries: 1 }, true);
  expect(await tickPullRequest(tick, pr())).toBe('DISABLE_AUTOMERGE');
  expect(await tickPullRequest(tick, pr({ autoMerge: false }))).toBe('AGENT');
  expect(git(origin, 'log', '-1', '--format=%s', 'fix-thing')).toBe('Resolve the conflict');
  expect(await tickPullRequest(tick, pr({ autoMerge: false }))).toBe('SET_TO_AUTOMERGE');
});

test('A complete agent that commented no longer works, so auto-merge goes back on (#915)', async () => {
  const { tick } = agentAt({ state: 'complete', tries: 1, finished: true });
  expect(await tickPullRequest(tick, pr({ autoMerge: false }))).toBe('SET_TO_AUTOMERGE');
});

test('A complete agent that has not yet commented is still working (#915)', async () => {
  const { tick } = agentAt({ state: 'complete', tries: 1 });
  expect(await tickPullRequest(tick, pr({ autoMerge: false }))).toBe('AGENT');
});

test("A comment newer than tf's last comment and push enters the agent machine", async () => {
  const fake = github({
    comments: [comment('tf said this\n\n<!-- tf:agent-comment -->', '2026-12-01T00:00:00Z'), comment('Please rename it', '2026-12-02T00:00:00Z')],
    pushed: '2026-12-01T12:00:00Z',
  });
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr({ autoMerge: false }))).toBe('AGENT');
});

test('A comment that tf answered with a push leaves the pull request waiting', async () => {
  const fake = github({ comments: [comment('Please rename it', '2026-12-02T00:00:00Z')], pushed: '2026-12-03T00:00:00Z' });
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr())).toBe('WAIT');
});

test('A comment that tf answered with a comment leaves the pull request waiting, without reading the head', async () => {
  const fake = github({
    comments: [comment('Please rename it', '2026-12-02T00:00:00Z'), comment('Done.\n\n<!-- tf:agent-comment -->', '2026-12-03T00:00:00Z')],
  });
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr())).toBe('WAIT');
  expect(paths(fake.requests).some(line => line.includes('/commits/'))).toBe(false);
});

test("A bot's comment after tf's push leaves the pull request waiting (#799)", async () => {
  const fake = github({
    comments: [comment('Please rename it', '2026-12-02T00:00:00Z'), { ...comment('Coverage report', '2026-12-04T00:00:00Z'), user: { type: 'Bot' } }],
    pushed: '2026-12-03T00:00:00Z',
  });
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr())).toBe('WAIT');
});

// #893: a run-ci pull request is judged by its own tests run, so a failed one blocks it until an agent fixes it forward.
const run = (status: string, conclusion: string | null, updatedAt = '2026-12-02T00:00:00Z') => ({
  id: 1,
  status,
  conclusion,
  head_sha: 'abc',
  updated_at: updatedAt,
});

test('A run-ci pull request whose newest own tests run on its head failed enters the agent machine', async () => {
  const fake = github({ runs: [run('completed', 'failure')] });
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr({ autoMerge: false, labels: ['run-ci'] }))).toBe('AGENT');
  const listed = fake.requests.find(({ url }) => url.includes('/actions/workflows/tests.yml/runs'));
  expect(new URL(String(listed?.url)).searchParams.get('head_sha')).toBe('abc');
});

test('A run-ci pull request whose newest own tests run timed out enters the agent machine', async () => {
  const fake = github({ runs: [run('completed', 'timed_out')] });
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr({ autoMerge: false, labels: ['run-ci'] }))).toBe('AGENT');
});

test.each([
  ['still running', [run('in_progress', null)]],
  ['passed', [run('completed', 'success')]],
  ['not started', []],
])('A run-ci pull request whose newest own tests run is %s waits', async (_, runs) => {
  const fake = github({ runs });
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr({ labels: ['run-ci'] }))).toBe('WAIT');
});

test('A pull request without run-ci waits without reading its tests runs', async () => {
  const fake = github({ runs: [run('completed', 'failure')] });
  expect(await tickPullRequest({ github: fake.github, repo, cwd: '.' }, pr())).toBe('WAIT');
  expect(paths(fake.requests).some(line => line.includes('/actions/'))).toBe(false);
});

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

// #1233: a draft goes ready with auto-merge on, approved or not.
test('Each open pull request is ticked, and a draft is set to auto-merge', async () => {
  const fake = github({ pulls: [listed(1, {}), listed(2, { draft: true }), listed(3, { auto_merge: { merge_method: 'merge' } })] });
  await tickPullRequests({ github: fake.github, repo, cwd: '.' }, (_number, error) => {
    throw error;
  });
  const enabled = fake.requests
    .filter(({ body }) => String(body?.query).includes('enablePullRequestAutoMerge'))
    .map(({ body }) => (body?.variables as { pullRequestId: string } | undefined)?.pullRequestId);
  expect(enabled).toEqual(['PR_1', 'PR_2']);
});

test("The agent's prompt names the PR's branches and carries its comments", () => {
  const prompt = pullRequestAgentPrompt(pr(), [comment('Please rename it', '2026-12-02T00:00:00Z')]);
  expect(prompt).toContain('git merge origin/main');
  expect(prompt).toContain('`fix-thing`');
  expect(prompt).toContain('Please rename it');
  expect(prompt).toContain('.state/pr/comment.md');
});

// #974: a run-ci PR's failed run counts only if it finished after tf last acted, so a tf comment stops the agent loop.
const failedRun = (updatedAt: string) => ({ id: 1, status: 'completed', conclusion: 'failure', head_sha: 'abc', updated_at: updatedAt });
const tfComment = (createdAt: string) => comment('<!-- tf:agent-comment -->\nCould not fix it.', createdAt);

test("A run-ci pull request whose failed run completed before tf's latest comment waits", async () => {
  const fake = github({ runs: [failedRun('2026-12-02T00:00:00Z')], comments: [tfComment('2026-12-03T00:00:00Z')] });
  expect(await ownTestsFailed(fake.github, repo, pr({ labels: ['run-ci'] }))).toBe(false);
});

test("A run-ci pull request whose failed run completed after tf's latest push and comment counts it", async () => {
  const fake = github({ runs: [failedRun('2026-12-04T00:00:00Z')], comments: [tfComment('2026-12-03T00:00:00Z')] });
  expect(await ownTestsFailed(fake.github, repo, pr({ labels: ['run-ci'] }))).toBe(true);
});

test("A run-ci pull request whose failed run completed before tf's latest push waits", async () => {
  const fake = github({ runs: [failedRun('2026-11-30T00:00:00Z')] });
  expect(await ownTestsFailed(fake.github, repo, pr({ labels: ['run-ci'] }))).toBe(false);
});

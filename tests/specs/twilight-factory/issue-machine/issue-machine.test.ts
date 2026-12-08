import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { issueMachines } from '../../../../packages/twilight-factory/src/issue-machines.ts';
import { checkout, fakeGitHub, git, type Request, repo } from '../implementors/fakes.ts';

// #781: tf ticks the issue machine (packages/state-machines/issue/README.md) per issue, from GitHub's events, and
// runs its implementor. AGENT runs the agent machine with the issue's parameters.

type Handler = (event: { type: string; key: string; data: unknown; via: 'poll' }) => unknown;

const events = () => {
  const handlers: [string, Handler][] = [];
  return {
    on: (type: string, handler: Handler) => {
      handlers.push([type, handler]);
      return () => undefined;
    },
    emit: (type: string, data: unknown) => {
      for (const [listened, handler] of handlers) {
        if (type === listened || type.startsWith(`${listened}.`)) { handler({ type, key: '', data, via: 'poll' }); }
      }
    },
  };
};

const issue = (number: number, labels: string[] = [], state = 'open') =>
  ({ number, title: `Issue ${number}`, body: '', state, labels, author: 'kevin', url: `https://github.com/${repo}/issues/${number}` });

const setup = (answer?: (request: Request) => unknown, onLaunch?: () => void) => {
  const { cwd } = checkout();
  const github = fakeGitHub(answer);
  const source = events();
  const launched: string[] = [];
  const errors: unknown[] = [];
  const machines = issueMachines({
    events: source as never,
    github: github.github,
    repo,
    cwd,
    // As requestAgent does once the mod answers: resolves when the state file says working.
    launch: () => async (worktree, stateFile, seen) => {
      launched.push(path.relative(worktree, stateFile));
      onLaunch?.();
      const state = JSON.parse(readFileSync(stateFile, 'utf8'));
      writeFileSync(stateFile, JSON.stringify({ ...state, state: 'working', pid: process.pid, seen }));
    },
    onError: error => { errors.push(error); },
  });
  const dir = (number: number) => path.join(cwd, '.worktrees', `issue-${number}`);
  const writes = () => github.requests.filter(({ method }) => method !== 'GET').map(({ method, url }) => `${method} ${new URL(url).pathname}`);
  return { cwd, github, source, machines, launched, errors, dir, writes };
};

test('It closes an open epic once every sub-issue is closed', async () => {
  const { source, machines, writes, errors } = setup();
  source.emit('issues.opened', issue(130));
  source.emit('sub_issues.sub_issue_closed', { parent: 130, sub: 131, subIssues: { total: 2, open: 0 } });
  await machines.tick();
  expect(writes()).toContain('PATCH /repos/owner/name/issues/130');
  expect(errors).toEqual([]);
  machines.stop();
});

test('It leaves an epic with an open sub-issue, and an unclaimed issue, alone', async () => {
  const { source, machines, writes, launched, dir } = setup();
  source.emit('issues.opened', issue(140, ['claim']));
  source.emit('sub_issues.sub_issue_added', { parent: 140, sub: 141, subIssues: { total: 2, open: 1 } });
  source.emit('issues.opened', issue(90));
  await machines.tick();
  await machines.tick();
  expect(writes()).toEqual([]);
  expect(launched).toEqual([]);
  expect(existsSync(dir(140))).toBe(false);
  expect(existsSync(dir(90))).toBe(false);
  machines.stop();
});

test('A claimed issue gets a worktree and an agent, started once', async () => {
  const { source, machines, launched, dir } = setup();
  source.emit('issues.opened', issue(12, ['claim']));
  await machines.tick();
  await machines.tick();
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);
  expect(JSON.parse(readFileSync(path.join(dir(12), '.state/agent/agent.json'), 'utf8'))).toMatchObject({ state: 'working', tries: 1 });
  machines.stop();
});

test('An issue labeled claim later gets its agent then', async () => {
  const { source, machines, launched } = setup();
  source.emit('issues.opened', issue(12));
  await machines.tick();
  expect(launched).toEqual([]);
  source.emit('issues.labeled', { ...issue(12, ['claim']), label: 'claim' });
  await machines.tick();
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);
  machines.stop();
});

// #1463: an agent never comments on an issue, and no issue rests: one that ends with no commits starts again.
test('A complete agent with no commits posts nothing on the issue and starts again', async () => {
  const { cwd, source, machines, writes, dir, launched } = setup();
  git(cwd, 'worktree', 'add', '-q', dir(12), '-b', 'issue-12', 'origin/main');
  const stateFile = path.join(dir(12), '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 1, seen: '2026-12-01T00:00:00Z' }));
  writeFileSync(path.join(dir(12), '.state/agent/comment.md'), 'Nothing to change.');
  source.emit('issues.opened', issue(12, ['claim']));
  await machines.tick();
  await machines.tick();
  expect(writes()).toEqual([]);
  expect(launched).toEqual(['.state/agent/agent.json']);
  machines.stop();
});

// #1463: an issue is unworkable only when an open issue blocks it, or it is labeled icebox.
test('A claimed issue blocked by an open issue gets no agent until nothing blocks it', async () => {
  const { source, machines, launched } = setup();
  source.emit('issues.opened', { ...issue(12, ['claim']), blockedBy: 1 });
  await machines.tick();
  await machines.tick();
  expect(launched).toEqual([]);
  source.emit('issues.edited', { ...issue(12, ['claim']), blockedBy: 0 });
  await machines.tick();
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);
  machines.stop();
});

test("A new comment from someone else after the agent's run starts the agent again", async () => {
  const { cwd, source, machines, dir, launched } = setup();
  git(cwd, 'worktree', 'add', '-q', dir(12), '-b', 'issue-12', 'origin/main');
  const stateFile = path.join(dir(12), '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 1, seen: '2026-12-01T00:00:00Z', finished: true }));
  source.emit('issues.opened', issue(12, ['claim']));
  source.emit('issue_comment.created', { issue: 12, id: 1, body: 'Its answer\n\n<!-- tf:agent-comment -->', author: 'thekevinbot', url: '', createdAt: '2026-12-02T00:00:00Z' });
  await machines.tick();
  expect(launched).toEqual([]);
  source.emit('issue_comment.created', { issue: 12, id: 2, body: 'Try the other way.', author: 'kevin', url: '', createdAt: '2026-12-02T01:00:00Z' });
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);
  machines.stop();
});

// #802: a comment made while tf was down still counts, as lastChange comes from the issue's comments on GitHub.
test("A comment made before tf started, after the agent's run, starts the agent again", async () => {
  const comments = [
    { id: 1, body: 'Its answer\n\n<!-- tf:agent-comment -->', created_at: '2026-12-02T00:00:00Z' },
    { id: 2, body: 'Try the other way.', created_at: '2026-12-02T01:00:00Z' },
  ];
  const { cwd, source, machines, dir, launched } = setup(({ method, url }) =>
    method === 'GET' && new URL(url).pathname === '/repos/owner/name/issues/12/comments' ? comments : undefined);
  git(cwd, 'worktree', 'add', '-q', dir(12), '-b', 'issue-12', 'origin/main');
  const stateFile = path.join(dir(12), '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 1, seen: '2026-12-01T00:00:00Z', finished: true }));
  source.emit('issues.opened', issue(12, ['claim']));
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);
  machines.stop();
});

test("A closed issue's worktree is removed", async () => {
  const { cwd, source, machines, dir } = setup();
  git(cwd, 'worktree', 'add', '-q', dir(14), '-b', 'issue-14', 'origin/main');
  source.emit('issues.closed', issue(14, ['claim'], 'closed'));
  await machines.tick();
  expect(existsSync(dir(14))).toBe(false);
  machines.stop();
});

// #1132: a sub-issue's epic is claimed when it is open and labeled claim; #1130 feeds it to the issue machine.
test("A sub-issue's epic counts as claimed while it is open and labeled claim", async () => {
  const { source, machines } = setup();
  source.emit('issues.opened', issue(150));
  source.emit('sub_issues.sub_issue_added', { parent: 150, sub: 151, subIssues: { total: 1, open: 1 } });
  source.emit('issues.opened', issue(151));
  source.emit('issues.opened', issue(160, ['claim']));
  expect(machines.epicClaimed(151)).toBe(false);
  expect(machines.epicClaimed(160)).toBe(false);
  source.emit('issues.labeled', { ...issue(150, ['claim']), label: 'claim' });
  expect(machines.epicClaimed(151)).toBe(true);
  source.emit('issues.closed', issue(150, ['claim'], 'closed'));
  expect(machines.epicClaimed(151)).toBe(false);
  source.emit('issues.reopened', issue(150, ['claim']));
  expect(machines.epicClaimed(151)).toBe(true);
  source.emit('sub_issues.sub_issue_removed', { parent: 150, sub: 151, subIssues: { total: 0, open: 0 } });
  expect(machines.epicClaimed(151)).toBe(false);
  machines.stop();
});

// #1186: an agent that ends with commits is delivered when its state file says so, not on the next loop tick.
test("An agent that finishes with commits gets its PR without waiting for the next tick", async () => {
  const { source, machines, github, dir } = setup(({ url, body }) => {
    // #1377: the branch's pull requests come from a REST read.
    if (!url.endsWith('/graphql')) { return new URL(url).pathname.endsWith('/pulls') ? [] : {}; }
    const query = String(body?.query);
    if (query.includes('IssuePullRequests')) { return { data: { repository: { issue: { closedByPullRequestsReferences: { nodes: [] } } } } }; }
    if (query.includes('RepositoryId')) { return { data: { repository: { id: 'R_1' } } }; }
    if (query.includes('PullRequestCreate')) { return { data: { createPullRequest: { pullRequest: { url: 'https://github.com/owner/name/pull/40' } } } }; }
    return { data: {} };
  });
  source.emit('issues.opened', issue(12, ['claim']));
  await machines.tick();
  const stateFile = path.join(dir(12), '.state/agent/agent.json');
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ state: 'working' });
  git(dir(12), 'commit', '-q', '--allow-empty', '-m', 'Fix the thing');
  writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(readFileSync(stateFile, 'utf8')), state: 'complete' }));
  const created = () => github.requests.some(({ body }) => String(body?.query).includes('PullRequestCreate'));
  // No tick runs here, so the wait only covers the four GraphQL calls the throttle spaces a second apart.
  await vi.waitFor(() => expect(created()).toBe(true), { timeout: 10_000, interval: 50 });
  machines.stop();
});

// #1311: icebox, or no claim, keeps a stopped agent stopped; a new comment restarts only an agent the issue would run.
// Here claim goes while the agent starts, so tf's own label change after the start must not bring claim back.
test('A new comment does not restart the agent on an issue that lost claim while its agent started', async () => {
  let unclaim: () => void = () => undefined;
  const { source, machines, launched, dir } = setup(undefined, () => unclaim());
  unclaim = () => {
    source.emit('issues.unlabeled', { ...issue(12), label: 'claim' });
    source.emit('issues.labeled', { ...issue(12, ['icebox']), label: 'icebox' });
  };
  source.emit('issues.opened', issue(12, ['claim']));
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);
  unclaim = () => undefined;
  const stateFile = path.join(dir(12), '.state/agent/agent.json');
  writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(readFileSync(stateFile, 'utf8')), state: 'complete' }));
  source.emit('issue_comment.created', { issue: 12, id: 3, body: 'Later thoughts.', author: 'kevin', url: '', createdAt: '2099-01-01T00:00:00Z' });
  await machines.tick();
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);
  machines.stop();
});

// #1339 kept, #1388: an issue's state comes only from its gh events, never a direct read; its close event stops the
// agent and cleans up.
test("An issue's agent starts without a direct read of the issue, and its close event stops it and cleans up", async () => {
  const { source, machines, launched, dir, github } = setup();
  source.emit('issues.opened', issue(12, ['claim']));
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);
  expect(github.requests.filter(({ method, url }) => method === 'GET' && new URL(url).pathname === '/repos/owner/name/issues/12')).toEqual([]);
  source.emit('issues.closed', issue(12, ['claim'], 'closed'));
  await machines.tick();
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);
  expect(existsSync(dir(12))).toBe(false);
  machines.stop();
});

// #1382: once the agent's PR merges, its commits are on origin/main while the issue's close event can still lag. The
// agent delivered, so tf posts nothing and labels nothing.
test("A delivered agent whose PR merged posts nothing before the issue's close event arrives", async () => {
  const { cwd, source, machines, writes, dir, launched } = setup();
  git(cwd, 'worktree', 'add', '-q', dir(12), '-b', 'issue-12', 'origin/main');
  git(dir(12), 'commit', '-q', '--allow-empty', '-m', 'Fix main');
  git(dir(12), 'push', '-q', 'origin', 'issue-12');
  git(cwd, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #40', 'origin/issue-12');
  git(cwd, 'push', '-q', 'origin', 'main');
  git(cwd, 'fetch', '-q', 'origin');
  const stateFile = path.join(dir(12), '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 1, seen: '2026-12-01T00:00:00Z' }));
  source.emit('issues.opened', issue(12, ['claim', 'red']));
  await machines.tick();
  expect(writes()).toEqual([]);
  expect(launched).toEqual([]);
  machines.stop();
});

// #1595: the agent's COMMENT links its blocker, but GitHub reports the link only on its next poll. Until then the issue
// counts as blocked, or the next tick would start the agent again and file its blocker twice.
test('An agent that names its blocker does not start again before GitHub reports the link', async () => {
  const { source, machines, launched, dir, writes } = setup(({ method, url }) =>
    method === 'GET' && url.endsWith('/issues/7') ? { number: 7, id: 700 } : undefined);
  source.emit('issues.opened', issue(12, ['claim']));
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);
  const stateFile = path.join(dir(12), '.state/agent/agent.json');
  writeFileSync(path.join(path.dirname(stateFile), 'blocked-by.md'), '#7\n');
  writeFileSync(stateFile, JSON.stringify({ ...JSON.parse(readFileSync(stateFile, 'utf8')), state: 'complete' }));
  await machines.tick();
  await vi.waitFor(() => expect(writes()).toContain('POST /repos/owner/name/issues/12/dependencies/blocked_by'), { timeout: 5000, interval: 50 });
  await machines.tick();
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);
  source.emit('issues.edited', { ...issue(12, ['claim']), blockedBy: 0 });
  await machines.tick();
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json', '.state/agent/agent.json']);
  machines.stop();
});

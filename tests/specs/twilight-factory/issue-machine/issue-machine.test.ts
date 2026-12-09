/**
 * tf ticks the issue machine (packages/state-machines/issue/README.md) per issue, from GitHub's events, and runs its
 * implementor. AGENT runs the agent machine with the issue's parameters (#781).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { git } from '../implementors/fakes.ts';
import { issue, setup } from './issue-machine-fakes.ts';

/** An epic has no work of its own, so tf closes it once its last sub-issue closes. */
test('It closes an open epic once every sub-issue is closed', async () => {
  const { source, machines, writes, errors } = setup();
  source.emit('issues.opened', issue(130));
  source.emit('sub_issues.sub_issue_closed', { parent: 130, sub: 131, subIssues: { total: 2, open: 0 } });
  await machines.tick();
  expect(writes()).toContain('PATCH /repos/owner/name/issues/130');
  expect(errors).toEqual([]);
  machines.stop();
});

/**
 * An epic with an open sub-issue waits on that sub-issue, and an issue without claim waits on Kevin, so neither gets a
 * worktree, an agent or a write to GitHub.
 */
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

/**
 * Later ticks see the agent's state file and leave it running, so one claim never starts two agents on the same issue.
 */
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

/** Claim can come after the issue opens, and the label event alone is enough to start the agent. */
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

/**
 * An agent never comments on an issue, and no issue rests: one that ends with no commits starts again, and its
 * comment.md is never posted (#1463).
 */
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

/**
 * An issue is unworkable only when an open issue blocks it, or it is labeled icebox (#1463). Once the blocker clears,
 * the agent starts.
 */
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

/**
 * tf's own comment, marked with its hidden tag, doesn't count as news for the agent. A comment from anyone else after
 * the run does, and restarts it.
 */
test("A new comment from someone else after the agent's run starts the agent again", async () => {
  const { cwd, source, machines, dir, launched } = setup();
  git(cwd, 'worktree', 'add', '-q', dir(12), '-b', 'issue-12', 'origin/main');
  const stateFile = path.join(dir(12), '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 1, seen: '2026-12-01T00:00:00Z', finished: true }));
  source.emit('issues.opened', issue(12, ['claim']));
  source.emit('issue_comment.created', {
    issue: 12,
    id: 1,
    body: 'Its answer\n\n<!-- tf:agent-comment -->',
    author: 'thekevinbot',
    url: '',
    createdAt: '2026-12-02T00:00:00Z',
  });
  await machines.tick();
  expect(launched).toEqual([]);
  source.emit('issue_comment.created', { issue: 12, id: 2, body: 'Try the other way.', author: 'kevin', url: '', createdAt: '2026-12-02T01:00:00Z' });
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);
  machines.stop();
});

/**
 * A comment made while tf was down still counts, as the last change comes from the issue's comments on GitHub, not only
 * from live events (#802).
 */
test("A comment made before tf started, after the agent's run, starts the agent again", async () => {
  const comments = [
    { id: 1, body: 'Its answer\n\n<!-- tf:agent-comment -->', created_at: '2026-12-02T00:00:00Z' },
    { id: 2, body: 'Try the other way.', created_at: '2026-12-02T01:00:00Z' },
  ];
  const { cwd, source, machines, dir, launched } = setup(({ method, url }) =>
    method === 'GET' && new URL(url).pathname === '/repos/owner/name/issues/12/comments' ? comments : undefined,
  );
  git(cwd, 'worktree', 'add', '-q', dir(12), '-b', 'issue-12', 'origin/main');
  const stateFile = path.join(dir(12), '.state/agent/agent.json');
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 1, seen: '2026-12-01T00:00:00Z', finished: true }));
  source.emit('issues.opened', issue(12, ['claim']));
  await machines.tick();
  expect(launched).toEqual(['.state/agent/agent.json']);
  machines.stop();
});

/** Closing an issue ends its work, so tf removes its worktree. */
test("A closed issue's worktree is removed", async () => {
  const { cwd, source, machines, dir } = setup();
  git(cwd, 'worktree', 'add', '-q', dir(14), '-b', 'issue-14', 'origin/main');
  source.emit('issues.closed', issue(14, ['claim'], 'closed'));
  await machines.tick();
  expect(existsSync(dir(14))).toBe(false);
  machines.stop();
});

/**
 * A sub-issue's epic is claimed while it is open and labeled claim (#1132), and #1130 feeds that to the issue machine.
 * Closing, reopening or unlinking the epic changes the answer at once.
 */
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

/**
 * An agent that ends with commits is delivered as soon as its state file says so, not on the next loop tick (#1186).
 */
test('An agent that finishes with commits gets its PR without waiting for the next tick', async () => {
  const { source, machines, github, dir } = setup(({ url, body }) => {
    // #1377: the branch's pull requests come from a REST read.
    if (!url.endsWith('/graphql')) {
      return new URL(url).pathname.endsWith('/pulls') ? [] : {};
    }
    const query = String(body?.query);
    if (query.includes('IssuePullRequests')) {
      return { data: { repository: { issue: { closedByPullRequestsReferences: { nodes: [] } } } } };
    }
    if (query.includes('RepositoryId')) {
      return { data: { repository: { id: 'R_1' } } };
    }
    if (query.includes('PullRequestCreate')) {
      return { data: { createPullRequest: { pullRequest: { url: 'https://github.com/owner/name/pull/40' } } } };
    }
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

/**
 * Icebox, or no claim, keeps a stopped agent stopped, and a new comment restarts only an agent the issue would run
 * (#1311). Here claim goes while the agent starts, so tf's own label change after the start must not bring claim back.
 */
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

/**
 * An issue's state comes only from its gh events, never a direct read (#1339, #1388). Its close event stops the agent
 * and cleans up.
 */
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

/**
 * Once the agent's PR merges, its commits are on origin/main while the issue's close event can still lag (#1382). The
 * agent delivered, so tf posts nothing, labels nothing and starts nothing.
 */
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

/**
 * The agent's blocker link is written at once, but GitHub reports it only on its next poll (#1595). Until then the
 * issue counts as blocked, or the next tick would start the agent again and file its blocker twice.
 */
test('An agent that names its blocker does not start again before GitHub reports the link', async () => {
  const { source, machines, launched, dir, writes } = setup(({ method, url }) =>
    method === 'GET' && url.endsWith('/issues/7') ? { number: 7, id: 700 } : undefined,
  );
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

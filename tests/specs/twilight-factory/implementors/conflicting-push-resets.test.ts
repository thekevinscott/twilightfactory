/**
 * An agent that couldn't resolve a conflict on push was restarted on every DELIVER, with no cap (#1042). A fix for a failing main must never wait on Kevin, so tf recovers on its own by resetting the worktree.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { agentStep } from '../../../../packages/twilight-factory/src/implementors/agent.ts';
import { PULL_REQUEST_STATE_FILE, pullRequestAgent } from '../../../../packages/twilight-factory/src/implementors/pull-request.ts';
import { checkout, fakeGitHub, git, repo } from './fakes.ts';

const pr = { number: 40, nodeId: 'PR_40', draft: false, head: 'issue-12' };

const commitFile = (dir: string, file: string, text: string, message: string) => {
  writeFileSync(path.join(dir, file), text);
  git(dir, 'add', file);
  git(dir, 'commit', '-q', '-m', message);
};

const conflicting = (tries: number) => {
  const { cwd, origin } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12', 'main');
  git(dir, 'config', 'user.name', 'tf');
  git(dir, 'config', 'user.email', 'tf@example.com');
  commitFile(dir, 'tab.ts', 'keep the tab\n', 'Keep a tab picked');
  git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/issue-12');
  const other = path.join(cwd, 'other');
  git(cwd, 'clone', '-q', '-b', 'issue-12', origin, other);
  commitFile(other, 'tab.ts', 'theirs\n', 'Their change');
  git(other, 'push', '-q', 'origin', 'issue-12');
  commitFile(dir, 'tab.ts', 'mine\n', 'My change');
  const stateFile = path.join(dir, PULL_REQUEST_STATE_FILE);
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries }));
  return { cwd, dir, stateFile };
};

// Comments posted on the target, read back on the next GET, and the labels added to it.
const commentingGitHub = () => {
  const posted: string[] = [];
  const labels: string[] = [];
  const { github } = fakeGitHub(({ method, url, body }) => {
    if (method === 'POST' && url.endsWith('/labels')) {
      labels.push(...((body?.labels ?? []) as string[]));
      return [];
    }
    if (!url.includes('/comments')) {
      return {};
    }
    if (method === 'POST') {
      posted.push(String(body?.body));
      return {};
    }
    return posted.map(text => ({ body: text }));
  });
  return { github, posted, labels };
};

const head = (dir: string, ref: string) => git(dir, 'rev-parse', ref).trim();

/** The reset drops the local commits that keep conflicting, so the restarted agent works from what is on the remote branch. */
test('After three tries on a conflicting push, tf resets the worktree to the remote branch and restarts the agent', async () => {
  const { cwd, dir, stateFile } = conflicting(3);
  const { github, posted } = commentingGitHub();
  const target = pullRequestAgent({ github, repo, cwd, pr, launch: async () => undefined });
  expect(await agentStep(target, { lastChange: undefined })).toBe('DELIVER');
  expect(head(dir, 'HEAD')).toBe(head(dir, 'origin/issue-12'));
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toEqual({ state: 'not-started', tries: 3 });
  expect(posted).toEqual([]);
});

/** At six tries tf gives up on the agent but posts nothing and adds no label. A stuck agent ends quietly instead of pinging Kevin. */
test('After six tries on a conflicting push, tf resets the worktree and stops restarting the agent, without asking Kevin', async () => {
  const { cwd, dir, stateFile } = conflicting(6);
  const { github, posted, labels } = commentingGitHub();
  const launched: string[] = [];
  const target = pullRequestAgent({
    github,
    repo,
    cwd,
    pr,
    launch: async worktree => {
      launched.push(worktree);
    },
  });
  expect(await agentStep(target, { lastChange: undefined })).toBe('DELIVER');
  expect(head(dir, 'HEAD')).toBe(head(dir, 'origin/issue-12'));
  // The reset leaves no commits to deliver; marking the run finished stops the agent without a comment, and #1463
  // dropped the complete label that did it before.
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toEqual({ state: 'complete', tries: 6, finished: true });
  expect(labels).toEqual([]);
  expect(await agentStep(target, { lastChange: undefined })).toBe('WAIT');
  expect(launched).toEqual([]);
  expect(posted).toEqual([]);
});

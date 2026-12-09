/**
 * A push refused for any reason but a conflict, such as a pre-push hook, failed on every tick and never told the agent (#1271). tf now restarts the agent with the refusal's reason.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { agentPrompt } from '../../../../packages/twilight-factory/src/agent-prompt.ts';
import { agentStep } from '../../../../packages/twilight-factory/src/implementors/agent.ts';
import { PULL_REQUEST_STATE_FILE, pullRequestAgent } from '../../../../packages/twilight-factory/src/implementors/pull-request.ts';
import { ISSUE_STATE_FILE, issueAgent } from '../../../../packages/twilight-factory/src/implementors/issue.ts';
import { checkout, fakeGitHub, git, type Request, repo } from './fakes.ts';

const pr = { number: 40, nodeId: 'PR_40', draft: false, head: 'issue-12' };

const refused = () => {
  const { cwd } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12', 'main');
  git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/issue-12');
  writeFileSync(path.join(dir, 'tab.ts'), 'mine\n');
  git(dir, 'add', 'tab.ts');
  git(dir, 'commit', '-q', '-m', 'My change');
  const hook = path.join(cwd, '.git', 'hooks', 'pre-push');
  mkdirSync(path.dirname(hook), { recursive: true });
  writeFileSync(hook, '#!/bin/sh\necho "lint: tab.ts is unformatted" >&2\nexit 1\n');
  chmodSync(hook, 0o755);
  const stateFile = path.join(dir, PULL_REQUEST_STATE_FILE);
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 1 }));
  return { cwd, dir, stateFile };
};

const github = () =>
  fakeGitHub(({ url }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/pulls/40')) {
      return { number: 40, html_url: 'https://github.com/owner/name/pull/40', head: { ref: 'issue-12' }, base: { ref: 'main' } };
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    return {};
  });

/** A refused push resets the state to not-started, so the next tick starts the agent to fix whatever the hook rejected. */
test('A refused push restarts the agent', async () => {
  const { cwd, dir, stateFile } = refused();
  const launched: string[] = [];
  const target = pullRequestAgent({
    github: fakeGitHub().github,
    repo,
    cwd,
    pr,
    launch: async worktree => {
      launched.push(worktree);
    },
  });
  expect(await agentStep(target, { lastChange: undefined })).toBe('DELIVER');
  expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toMatchObject({ state: 'not-started', tries: 1 });
  expect(await agentStep(target, { lastChange: undefined })).toBe('START_AGENT');
  expect(launched).toEqual([dir]);
});

/** The agent can't fix what it can't see, so the hook's output goes into its prompt. */
test("The restarted agent's prompt carries the refusal's reason", async () => {
  const { cwd } = refused();
  const target = pullRequestAgent({ github: fakeGitHub().github, repo, cwd, pr, launch: async () => undefined });
  await agentStep(target, { lastChange: undefined });
  const prompt = await agentPrompt(github().github, repo, 'pr', 40, cwd);
  expect(prompt).toContain('lint: tab.ts is unformatted');
});

const graphql = (query: string) => {
  if (query.includes('RepositoryId')) {
    return { data: { repository: { id: 'R_1' } } };
  }
  if (query.includes('PullRequestCreate')) {
    return { data: { createPullRequest: { pullRequest: { url: 'https://github.com/owner/name/pull/40' } } } };
  }
  return { data: {} };
};

const delivering = () =>
  fakeGitHub(({ url, body }: Request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/graphql')) {
      return graphql(String(body?.query));
    }
    if (pathname.endsWith('/pulls')) {
      return [];
    }
    if (pathname.endsWith('/pulls/40')) {
      return { node_id: 'PR_40', draft: false };
    }
    if (pathname.endsWith('/issues/12')) {
      return { title: 'Fix the thing', body: 'The widget breaks.' };
    }
    if (pathname.endsWith('/comments')) {
      return [];
    }
    return {};
  });

/** An issue agent keeps its state file, so a push that goes through must drop the old reason (#1383). Otherwise the next restart sends the agent after a refusal that no longer applies. */
test('A delivered push drops the old refusal from the state file', async () => {
  const { cwd } = checkout();
  const dir = path.join(cwd, '.worktrees', 'issue-12');
  git(cwd, 'worktree', 'add', '-q', dir, '-b', 'issue-12', 'main');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'Fix the thing');
  const stateFile = path.join(dir, ISSUE_STATE_FILE);
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 1, refused: 'lint: tab.ts is unformatted' }));
  const { github: client } = delivering();
  const target = issueAgent({ github: client, repo, cwd, issue: { number: 12, title: 'Fix the thing', labels: ['claim'] }, launch: async () => undefined });
  expect(await agentStep(target, { lastChange: undefined })).toBe('DELIVER');
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  expect(state).not.toHaveProperty('refused');
  expect(state).toMatchObject({ state: 'complete', tries: 1 });
  const prompt = await agentPrompt(client, repo, 'issue', 12, cwd);
  expect(prompt).not.toContain('lint: tab.ts is unformatted');
});

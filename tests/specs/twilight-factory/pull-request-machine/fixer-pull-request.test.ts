import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { agentImplementor } from '../../../../packages/twilight-factory/src/implementors/agent.ts';
import { pullRequestAgent } from '../../../../packages/twilight-factory/src/implementors/pull-request.ts';
import { pullRequestAgentPrompt } from '../../../../packages/twilight-factory/src/pull-request-agent.ts';
import { checkout, fakeGitHub, git, type Request, repo } from '../implementors/fakes.ts';

// #1663: the agent on a failing main's fix PR (run-ci) said "Nothing to change" and left main failing for hours. It is
// the fixer: it owns every failure, never exits through comment.md, and restarts until it fixes or names a blocker.

const pr = { number: 1593, nodeId: 'PR_1593', draft: false, head: 'issue-1587', labels: ['run-ci'] };

test("A run-ci PR's prompt names its agent the fixer and has no comment.md exit", () => {
  const prompt = pullRequestAgentPrompt({ number: 1593, url: 'https://github.com/owner/name/pull/1593', head: 'issue-1587', base: 'main', runCi: true }, []);
  expect(prompt).toMatch(/you are the fixer/i);
  expect(prompt).not.toContain('comment.md');
});

const setup = (answer?: (request: Request) => unknown) => {
  const { cwd } = checkout();
  git(cwd, 'push', '-q', 'origin', 'main:issue-1587');
  const github = fakeGitHub(answer);
  const target = pullRequestAgent({ github: github.github, repo, cwd, pr, launch: async () => undefined });
  const dir = path.join(cwd, '.worktrees', 'issue-1587');
  const stateFile = path.join(dir, '.state/pr/agent.json');
  return { github, stateFile, actions: agentImplementor(target), readState: () => JSON.parse(readFileSync(stateFile, 'utf8')) };
};

test("A run-ci PR's agent that ends with no commits posts nothing and starts again", async () => {
  const { github, stateFile, actions, readState } = setup();
  await actions.CREATE_WORKTREE();
  writeFileSync(stateFile, JSON.stringify({ state: 'complete', tries: 1 }));
  writeFileSync(path.join(path.dirname(stateFile), 'comment.md'), 'Nothing to change. The failures come from main.');
  await actions.COMMENT();
  expect(github.requests.filter(({ method }) => method !== 'GET')).toEqual([]);
  expect(readState()).toEqual({ state: 'not-started', tries: 1 });
});

test("A run-ci PR's blocked agent links its blocker on the issue the PR fixes", async () => {
  const { github, stateFile, actions } = setup(({ method, url }) =>
    method === 'GET' && url.endsWith('/issues/7') ? { number: 7, id: 700 } : undefined);
  await actions.CREATE_WORKTREE();
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(path.join(path.dirname(stateFile), 'blocked-by.md'), '#7\n');
  await actions.COMMENT();
  expect(github.requests.map(({ method, url }) => `${method} ${new URL(url).pathname}`)).toEqual([
    'GET /repos/owner/name/issues/7',
    'POST /repos/owner/name/issues/1587/dependencies/blocked_by',
  ]);
});

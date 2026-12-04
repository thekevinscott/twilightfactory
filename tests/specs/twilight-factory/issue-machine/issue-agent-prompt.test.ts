import { expect, test } from 'vitest';
import { issueAgentPrompt } from '../../../../packages/twilight-factory/src/issue-machines.ts';
import { fakeGitHub, repo } from '../implementors/fakes.ts';

// #805: the tf-worker agent has no GitHub access, so the issue agent's task carries the issue and its comments.

test("The issue agent's task carries the issue's title, body and comments, and names its comment.md", async () => {
  const { github } = fakeGitHub(({ url }) => (new URL(url).pathname.endsWith('/comments')
    ? [{ body: 'Use the second approach', created_at: '2026-12-02T00:00:00Z' }]
    : { title: 'Fix the thing', body: 'The thing is broken.' }));
  const prompt = await issueAgentPrompt(github, repo, 12);
  expect(prompt).toContain('Work on issue #12: Fix the thing');
  expect(prompt).toContain('The thing is broken.');
  expect(prompt).toContain('Use the second approach');
  expect(prompt).toContain('.state/agent/comment.md');
  expect(prompt).toContain('`issue-12`');
});

test("The issue agent's task says how to mark a change that needs Kevin's approval", async () => {
  const { github } = fakeGitHub(({ url }) => (new URL(url).pathname.endsWith('/comments') ? [] : { title: 't', body: 'b' }));
  expect(await issueAgentPrompt(github, repo, 12)).toContain("Needs Kevin's approval:");
});

// #251: the first commit's body opens the PR body, so the task asks for a summary there.
test("The issue agent's task asks for a commit body that says what changed and why", async () => {
  const { github } = fakeGitHub(({ url }) => (new URL(url).pathname.endsWith('/comments') ? [] : { title: 't', body: 'b' }));
  expect(await issueAgentPrompt(github, repo, 12)).toContain('commit message a body of one or two plain sentences on what changed and why');
});

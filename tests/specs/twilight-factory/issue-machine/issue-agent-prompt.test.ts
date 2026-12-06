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

// #1099: Kevin approves a behaviour, so an approval PR's body says what he'll see tf do, not the machine's states.
test("The issue agent's task asks an approval change's commit body for what Kevin will see tf do differently", async () => {
  const { github } = fakeGitHub(({ url }) => (new URL(url).pathname.endsWith('/comments') ? [] : { title: 't', body: 'b' }));
  const prompt = await issueAgentPrompt(github, repo, 12);
  expect(prompt).toContain('what Kevin will see tf do differently');
  expect(prompt).toContain('no state names');
});

// #1115: a fresh attempt after Kevin closed a PR unmerged starts from what he said there.
test("The issue agent's task carries the issue's PRs closed unmerged and their comments", async () => {
  const { github } = fakeGitHub(({ url }) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/graphql')) {
      const pull = { number: 40, headRefName: 'issue-12', headRefOid: 'abc', merged: false, closed: true, isDraft: false, url: 'https://github.com/owner/name/pull/40' };
      return { data: { repository: { issue: { closedByPullRequestsReferences: { nodes: [pull] } } } } };
    }
    if (pathname.endsWith('/issues/40/comments')) { return [{ body: 'Wrong approach, keep the old flag', created_at: '2026-12-03T00:00:00Z' }]; }
    if (pathname.endsWith('/comments')) { return []; }
    return { title: 't', body: 'b' };
  });
  const prompt = await issueAgentPrompt(github, repo, 12);
  expect(prompt).toContain('https://github.com/owner/name/pull/40');
  expect(prompt).toContain('Wrong approach, keep the old flag');
});
